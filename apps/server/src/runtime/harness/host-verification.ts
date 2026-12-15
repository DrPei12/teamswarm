import path from "node:path";
import { fileURLToPath } from "node:url";
import { privateWorkspacePaths, WorkspaceAccess } from "../workspace/workspace-access.js";
import { conflict } from "../../api/errors.js";
import {
  codexCommand,
  codexReviewPermissions,
  isBoundedReviewSandbox,
} from "./codex.js";
import { CodexReviewCommands } from "./codex-review-commands.js";
import { prepareExecutionEnvironment } from "./execution-environment.js";
import { checkInput } from "../host/host-workspace.js";
import { parse } from "../core/validation.js";
import { redact } from "../permissions/redact.js";
import type { ExecutionApproval, HarnessRequest } from "../core/types.js";

export function hostCheckAvailable() {
  if (process.platform !== "win32") return false;
  try {
    codexCommand();
    return true;
  } catch {
    return false;
  }
}

type Hooks = {
  workspace: string;
  scratch: string;
  credentialEnv: string | null;
  onEvent: HarnessRequest["onEvent"];
  approve: (
    details: string,
    signal: AbortSignal,
  ) => Promise<ExecutionApproval | undefined>;
  current: () => { runId: string; editId: string | null };
  record: (data: Record<string, unknown>) => string;
};

// A direct Host command gets its own approval, a restricted read profile
// and one writable temporary directory. It never receives a model lease.
function sandbox(workspace: string, scratch: string) {
  const base = codexReviewPermissions(workspace, scratch);
  const prefix = "permissions.teamswarm-review.";
  const files: Record<string, string> = {
    ":minimal": "read",
    [workspace]: "read",
    [scratch]: "write",
    [path.dirname(process.execPath)]: "read",
  };
  for (const name of [".env*", ...privateWorkspacePaths]) {
    files[path.join(workspace, name)] = "deny";
    files[path.join(workspace, "**", name)] = "deny";
  }
  return {
    [prefix + "filesystem"]: files,
    [prefix + "network.enabled"]: false,
    "features.prefer_mxc": base["features.prefer_mxc"],
    "shell_environment_policy.inherit": "core",
    // Node normally canonicalizes every ancestor of the current directory.
    // A restricted Windows guest cannot inspect the parent of the project.
    "shell_environment_policy.set": {
      TEMP: scratch,
      TMP: scratch,
      TMPDIR: scratch,
      NODE_OPTIONS: "--preserve-symlinks --preserve-symlinks-main",
      NPM_CONFIG_OFFLINE: "true",
    },
  };
}

// Point the Host back to failing project lines. Treat paths in stderr as
// untrusted and re-check the project boundary before reading any excerpt.
export function diagnosticLocations(workspace: string, output: string) {
  const access = new WorkspaceAccess(workspace);
  const snippets: {
    path: string;
    line: number;
    startLine: number;
    text: string;
  }[] = [];
  const seen = new Set<string>();
  // Include file URLs and native stack frames. Prefer the actual assertion
  // frame over test-runner headers such as "test at <file>:1:1".
  const lines = output.split(/\r?\n/);
  const order = [
    ...lines.filter((s) => /^\s*at /.test(s)),
    ...lines.filter((s) => !/^\s*at /.test(s)),
  ];
  let reads = 0;
  for (const raw of order) {
    if (snippets.length >= 3 || reads >= 10) break;
    const frame = raw
      .trim()
      .replace(/^at (?:async )?(?:.* \()?/, "")
      .replace(/^test at /, "");
    const match =
      /^(.+?\.(?:[cm]?[jt]sx?|py|rs|java|go|cs|cpp|c|h|vue|svelte|css)):(\d+)(?::\d+)?\)?(?:\s|$)/i.exec(
        frame,
      );
    if (!match) continue;
    try {
      const name = match[1].startsWith("file:")
        ? fileURLToPath(match[1])
        : match[1];
      const file = WorkspaceAccess.relative(
        path.relative(workspace, path.resolve(workspace, name)),
      );
      const line = Number(match[2]);
      if (line < 1 || !Number.isSafeInteger(line) || seen.has(file)) continue;
      reads++;
      const current = access.read(file, 0, 2 * 1024 * 1024);
      if (!current.text) continue;
      const code = current.text.split(/\r?\n/);
      if (line > code.length) continue;
      const first = Math.max(line - 5, 0),
        text = code
          .slice(first, line + 2)
          .map((s) => s.slice(0, 280))
          .join("\n");
      snippets.push({ path: file, line, startLine: first + 1, text });
      seen.add(file);
    } catch {
      /* A missing or private diagnostic path is never a read grant. */
    }
  }
  return snippets;
}

export async function verifyAsHost(
  hooks: Hooks,
  raw: unknown,
  operation: string,
  signal: AbortSignal,
) {
  const {
    argv,
    reason,
    timeoutMs = 30000,
    purpose = "verification",
  } = parse(checkInput, raw);
  if (!hostCheckAvailable())
    throw conflict(
      "host_check_unavailable",
      "A Windows Codex sandbox is required for project commands.",
    );
  if (!argv[0].trim() || argv.some((s) => s.includes("\0")))
    throw conflict(
      "invalid_command",
      "Provide a nonempty executable and valid arguments.",
    );
  const bound = hooks.current();
  const current = () => {
    signal.throwIfAborted();
    const active = hooks.current();
    if (active.runId !== bound.runId || active.editId !== bound.editId)
      throw conflict(
        "host_check_changed",
        "The project changed after the check was requested. Review the updated files.",
      );
  };
  const command = argv.map((item, i) =>
    i === 0 && /^node(?:\.exe)?$/i.test(item) ? process.execPath : item,
  );
  const details = JSON.stringify(
    { command, cwd: hooks.workspace, reason, timeoutMs, purpose },
    null,
    2,
  );
  if (
    Buffer.byteLength(details) > 23000 ||
    redact(details, hooks.credentialEnv) !== details
  )
    throw conflict(
      "host_check_preview",
      "Use a shorter command without credentials.",
    );
  const approval = await hooks.approve(details, signal);
  current();
  if (!approval)
    throw conflict(
      "approval_denied",
      "The check was declined. Do not run it again without a new user request.",
    );
  hooks.onEvent({
    type: "transcript.item",
    data: {
      id: operation,
      kind: "command",
      title: command.map((s) => JSON.stringify(s)).join(" "),
      text: "",
      status: "running",
    },
  });
  const env = prepareExecutionEnvironment(hooks.scratch, {});
  let record: Record<string, unknown> | undefined;
  const runner = new CodexReviewCommands(
    codexCommand(),
    sandbox(hooks.workspace, env.directory),
    {
      workspace: hooks.workspace,
      assertReviewCommand: current,
      onEvent: (e) => {
        if (e.type !== "transcript.item") hooks.onEvent(e);
      },
      recordReviewCommand: (data) => {
        const { reviewCommandLane: _review, ...entry } = data;
        record = entry;
        return operation;
      },
    },
    env,
    (policy, dir) =>
      policy?.networkAccess === false && isBoundedReviewSandbox(policy, dir),
  );
  try {
    const result = await runner.call(
      operation,
      { argv: command, timeoutMs },
      signal,
    );
    current();
    if (!record)
      throw conflict(
        "host_check_missing",
        "The command runner returned no execution record.",
      );
    const evidenceEventId = hooks.record(
      redact(
        {
          ...record,
          hostCheck: { ...bound, approvalId: approval.id, purpose },
        },
        hooks.credentialEnv,
      ),
    );
    return {
      exitCode: result.exitCode,
      output: redact(result.output, hooks.credentialEnv),
      ...(result.exitCode !== 0
        ? {
            locations: redact(
              diagnosticLocations(hooks.workspace, result.output),
              hooks.credentialEnv,
            ),
          }
        : {}),
      evidenceEventId,
    };
  } finally {
    await runner.close();
  }
}
