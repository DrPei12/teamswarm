import path from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { codexCommand } from "../../../apps/server/dist/runtime/harness/codex.js";
import {
  spawnOwned,
  requestOwnedJobStop,
  confirmOwnedExit,
} from "../../../apps/server/dist/runtime/harness/owned-process.js";
import { randomBytes } from "node:crypto";
import { ModelGateway } from "../../../apps/server/dist/runtime/models/model-gateway.js";
import { meter, metering, commandShape } from "./meter.mjs";

function claudeCommand() {
  const file = process.platform === "win32" ? "claude.exe" : "claude";
  const command =
    process.env.TEAM_BENCH_CLAUDE_BIN ??
    (process.env.PATH ?? "")
      .split(path.delimiter)
      .filter((p) => path.isAbsolute(p))
      .map((p) => path.join(p, file))
      .find((p) => existsSync(p));
  if (!command || !path.isAbsolute(command))
    throw Error("Claude Code executable unavailable");
  return { command, args: [] };
}

// Same upstream as the product, with the original CLI running its own tool loop.
// Only the wire protocol is adapted. No Team tools, tasks or Host prompts.
export async function sharedNative(params) {
  const { route, base, model = "qwen-plus", requests } = params;
  const guard = await meter({
    connection: params.connection,
    model,
    requests,
    file: path.join(base, "requests.jsonl"),
  });
  const envName = "COMPARISON_" + randomBytes(8).toString("hex").toUpperCase();
  process.env[envName] = guard.token;
  const dir = path.join(base, "gateway");
  mkdirSync(dir, { recursive: true });
  const gateway = new ModelGateway(dir);
  let lease;
  try {
    lease = await gateway.lease({
      model,
      harness: route === "codex" ? "codex" : "claude-code",
      protocol: "chat-completions",
      access: params.task.writes.length ? "workspace-write" : "read-only",
      provider: params.connection ?? "dashscope",
      baseUrl: guard.baseUrl,
      credentialEnv: envName,
      effort: params.effort,
    });
    const result = await native({ ...params, model, lease });
    const observed = metering(guard.log);
    return {
      ...result,
      cliUsage: result.usage,
      cliModel: result.reportedModel,
      ...observed,
      ok:
        result.ok &&
        !guard.blocked.length &&
        observed.successful > 0 &&
        observed.reportedModel.includes(model),
      ...(guard.blocked.length ? { reason: "comparison_budget" } : {}),
    };
  } finally {
    delete process.env[envName];
    await lease?.release();
    await gateway.close();
    await guard.close();
  }
}

export async function native({
  route,
  task,
  folder,
  timeout,
  model,
  lease,
  base,
}) {
  const codex = route === "codex",
    write = task.writes.length > 0;
  const { command, args } = codex ? codexCommand() : claudeCommand();
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(PATH|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|PATHEXT|PROGRAMDATA|PROGRAMFILES(\(X86\))?|SYSTEMROOT|SYSTEMDRIVE|COMSPEC|WINDIR|OS|TEMP|TMP|LANG|HOMEDRIVE|HOMEPATH|NUMBER_OF_PROCESSORS|PSMODULEPATH)$/i.test(
        k,
      ),
    ),
  );
  const version = execFileSync(command, [...args, "--version"], {
    cwd: folder,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
  }).trim();
  if (lease) {
    const home = path.join(base, "accounts", route);
    mkdirSync(home, { recursive: true });
    Object.assign(
      env,
      codex
        ? { CODEX_HOME: home, COMPARISON_KEY: lease.token }
        : {
            CLAUDE_CONFIG_DIR: home,
            ANTHROPIC_API_KEY: lease.token,
            ANTHROPIC_BASE_URL: lease.config.baseUrl.replace(/\/v1$/, ""),
            CLAUDE_CODE_MAX_RETRIES: "0",
            ENABLE_TOOL_SEARCH: "false",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
            ANTHROPIC_SMALL_FAST_MODEL: model,
            ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
            ANTHROPIC_DEFAULT_SONNET_MODEL: model,
            ANTHROPIC_DEFAULT_OPUS_MODEL: model,
            CLAUDE_CODE_SUBAGENT_MODEL: model,
          },
    );
  }
  const options = codex
    ? [
        "exec",
        "--ephemeral",
        "--json",
        "--ignore-user-config",
        "--sandbox",
        write ? "workspace-write" : "read-only",
        ...(lease
          ? [
              "-c",
              'model_provider="comparison"',
              "-c",
              'model_providers.comparison.name="Comparison"',
              "-c",
              "model_providers.comparison.base_url=" +
                JSON.stringify(lease.config.baseUrl),
              "-c",
              'model_providers.comparison.env_key="COMPARISON_KEY"',
              "-c",
              'model_providers.comparison.wire_api="responses"',
            ]
          : []),
        ...(process.platform === "win32"
          ? ["-c", 'windows.sandbox="mxc"']
          : []),
        "-c",
        'web_search="disabled"',
        "-c",
        "features.multi_agent=false",
        "-c",
        "features.multi_agent_v2=false",
        ...(model ? ["--model", model] : []),
        "-",
      ]
    : [
        "--print",
        ...(lease
          ? ["--bare", "--restricted"]
          : ["--safe-mode", "--setting-sources", "user"]),
        "--strict-mcp-config",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-budget-usd",
        "0.75",
        "--permission-mode",
        write ? "acceptEdits" : "dontAsk",
        "--tools",
        write
          ? "Read,Glob,Grep,Search,Edit,Write"
          : "Read,Glob,Grep,Search,Bash",
        ...(!write
          ? [
              "--allowedTools",
              "Bash(ls)",
              "Bash(ls -la)",
              "Bash(pwd)",
              "Bash(rg --files)",
            ]
          : []),
        ...(model ? ["--model", model] : []),
      ];
  let answer = "",
    usage,
    reportedModel,
    turnEnded = false,
    failed = false,
    timedOut = false,
    firstActivityMs;
  let errors = "";
  const start = performance.now(),
    operations = [];
  const child = await spawnOwned(
    command,
    [...args, ...options],
    { cwd: folder, env, windowsHide: true },
    true,
  );
  const done = once(child, "close");
  const timer = setTimeout(() => {
    timedOut = true;
    if (!requestOwnedJobStop(child)) child.kill();
  }, timeout);
  const lines = createInterface({ input: child.stdout });
  child.stderr.on("data", (s) => {
    if (errors.length < 5000) errors += s;
  });
  child.stdin.end(task.prompt + "\n");
  try {
    for await (const line of lines) {
      let data;
      try {
        data = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        data.type === "item.started" ||
        data.type === "item.completed" ||
        data.type === "assistant"
      )
        firstActivityMs ??= Math.round(performance.now() - start);
      if (data.type === "system" && data.subtype === "init")
        reportedModel = data.model;
      if (data.type === "item.completed") {
        if (data.item.type === "agent_message") answer = data.item.text;
        else if (data.item.type !== "reasoning")
          operations.push({
            tool: data.item.type,
            status: data.item.status,
            exit: data.item.exit_code,
            shape: commandShape(data.item.command),
          });
      }
      if (data.type === "assistant") {
        reportedModel ??= data.message?.model;
        for (const item of data.message?.content ?? [])
          if (item.type === "tool_use") operations.push({ tool: item.name });
      }
      if (data.type === "turn.completed") {
        turnEnded = true;
        usage = data.usage;
      }
      if (data.type === "turn.failed" || data.type === "error") {
        errors += " " + (data.error?.message ?? data.message ?? "");
        if (data.type === "turn.failed") failed = true;
      }
      if (data.type === "result") {
        answer = data.result ?? "";
        usage = data.usage;
        turnEnded = true;
        failed = !!data.is_error || data.subtype !== "success";
        reportedModel = Object.keys(data.modelUsage ?? {})[0] ?? reportedModel;
        if (failed) errors += " " + answer + " " + data.subtype;
      }
    }
    const [exitCode] = await done;
    const exited = await confirmOwnedExit(child);
    const ok = exitCode === 0 && turnEnded && !failed && !timedOut && exited;
    const reason = timedOut
      ? "timeout"
      : /unauthoriz|log.?in|not logged|invalid_grant|\b401\b|token.*expir/i.test(
            errors,
          )
        ? "authentication"
        : /rate.limit|quota|limit reached|usage limit|\b429\b/i.test(errors)
          ? "quota_or_rate_limit"
          : /network|connect|certificate|fetch fail/i.test(errors)
            ? "connection"
            : /sandbox|access denied/i.test(errors)
              ? "sandbox"
              : "cli_error";
    return {
      ok,
      answer,
      version,
      requestedModel: model ?? "default",
      reportedModel,
      operations,
      firstActivityMs,
      durationMs: Math.round(performance.now() - start),
      exitCode,
      exited,
      usage,
      ...(!ok ? { reason } : {}),
    };
  } finally {
    clearTimeout(timer);
    lines.close();
  }
}
