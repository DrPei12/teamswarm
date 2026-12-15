import ignore from "ignore";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { z } from "zod";
import { badRequest, conflict, ServiceError } from "../../api/errors.js";
import {
  WorkspaceAccess,
  workspaceIdentity,
  sameWorkspace,
} from "../workspace/workspace-access.js";
import type { ToolSpec, WorkspaceIdentity } from "@team/contracts/runtime";
import { parse, tools } from "../core/validation.js";

const file = z.string().min(1).max(1000);
const search = z
  .object({
    query: z.string().min(1).max(300),
    mode: z.enum(["content", "paths"]).optional(),
    directory: file.optional(),
    pathFilter: z.string().min(1).max(200).optional(),
    caseSensitive: z.boolean().optional(),
    limit: z.number().int().positive().max(80).optional(),
    after: z
      .object({ path: file, line: z.number().int().min(0) })
      .strict()
      .optional(),
  })
  .strict();
const ranges = z
  .object({
    files: z
      .array(
        z
          .object({
            path: file,
            startLine: z.number().int().positive().optional(),
            endLine: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();
const edits = z
  .object({
    sourceMessageId: z.string().min(1).max(200).optional(),
    edits: z
      .array(
        z
          .object({
            path: file,
            oldText: z.string().max(18000),
            newText: z.string().max(18000),
            expectedSha256: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .nullable()
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
    selectionReason: z.string().max(1000).optional(),
    allocationDecision:
      tools.team_host_inline_edit.schema.shape.allocationDecision,
  })
  .strict();

export const checkInput = z
  .object({
    argv: z.array(z.string().max(4096)).min(1).max(64),
    timeoutMs: z.number().int().min(100).max(120000).optional(),
    reason: z.string().trim().min(1).max(300),
    purpose: z
      .enum(["verification", "diagnostic"])
      .optional()
      .describe(
        "Use diagnostic for an experiment or debugging probe. Only verification can satisfy a required check.",
      ),
  })
  .strict();

function spec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const { $schema: _dialect, ...inputSchema } = z.toJSONSchema(schema, {
    io: "input",
  });
  return { name, description, inputSchema };
}

export const workspaceSearch = spec(
  "team_search_workspace",
  "Find literal text or file paths recursively in this project, respecting .gitignore. Case-insensitive by default. mode=paths for filenames. Optional directory and pathFilter (path substring). Returns matching lines with 1-based numbers. For another page send next as after.",
  search,
);
export const workspaceRead = spec(
  "team_read_files",
  "Read 1–8 UTF-8 project files or 1-based inclusive line ranges together. Returns exact file text and versions. Inspect truncated ranges before editing.",
  ranges,
);
export const workspaceEdit = spec(
  "team_host_inline_edit",
  "Apply approved project edits directly as Host. Read existing files first. Supply path, exact unique oldText and replacement newText per edit; for a NEW file only use oldText='' and expectedSha256=null. Omit hashes for files already read this turn. Each batch is a user-visible diff (up to 16 non-overlapping replacements / 8 paths / 23 KB). You may edit again after checking results.",
  edits.omit({
    allocationDecision: true,
    selectionReason: true,
    sourceMessageId: true,
  }),
);
export const workspaceCheck = spec(
  "team_host_check",
  'Request approval to run one project verification command. Use argv as separate strings without a shell, e.g. ["node","--test","test/parser.test.mjs"]. Cwd=project, read-only project, writable temporary storage, network disabled. Returns exitCode and output. Mark exploratory probes as diagnostic. Resolve each failed verification before reporting success.',
  checkInput,
);

const soloAllowed = new Set([
  "team_context_index",
  "team_context_read",
  "team_state",
  "team_project_context",
  "team_acknowledge_context",
  "team_host_inline_edit",
  "team_read_file",
  "team_list_files",
  "team_search_workspace",
  "team_read_files",
  "team_host_check",
  "team_skill_list",
  "team_skill_read",
  "team_mcp_list",
  "team_mcp_schema",
  "team_mcp_call",
  "team_memory_list",
  "team_save_handoff_memo",
]);
export const allowedInSolo = (name: string) => soloAllowed.has(name);

const ignored = new Set([
  "dist",
  "build",
  "out",
  "coverage",
  ".cache",
  ".next",
  ".turbo",
  ".venv",
  "venv",
  "__pycache__",
  "target",
]);
type IgnoreScope = { base: string; rules: ReturnType<typeof ignore> };
function ignoredByProject(
  scopes: IgnoreScope[],
  name: string,
  directory: boolean,
) {
  const candidate = name + (directory ? "/" : "");
  for (let i = scopes.length - 1; i >= 0; --i) {
    const { base, rules } = scopes[i];
    const verdict = rules.test(candidate.slice(base.length));
    if (verdict.ignored || verdict.unignored) return verdict.ignored;
  }
  return false;
}
const pathKey = (value: string) =>
  process.platform === "win32" ? value.toLowerCase() : value;
const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);
const maxFile = 2 * 1024 * 1024;
const maxScan = 32 * 1024 * 1024;
// All direct reads go through the same path checks as the existing Team file tools.
export class HostWorkspace {
  private versions = new Map<string, string>();
  readonly identity: WorkspaceIdentity;
  private access: WorkspaceAccess;
  constructor(
    readonly directory: string,
    protectedRoots: string[],
  ) {
    this.identity = workspaceIdentity(directory);
    this.access = new WorkspaceAccess(directory, [], protectedRoots);
  }
  current() {
    if (!sameWorkspace(this.identity, workspaceIdentity(this.directory)))
      throw conflict(
        "workspace_identity",
        "The project directory changed. Start a new turn.",
      );
  }
  remember(result: unknown) {
    const file = result as { path?: string; sha256?: string; exists?: boolean };
    if (file?.path && file.sha256 && file.exists === true)
      this.versions.set(pathKey(file.path), file.sha256);
  }
  updated(files: { path: string; after: string }[]) {
    for (const file of files) this.versions.set(pathKey(file.path), file.after);
  }
  editInput(raw: unknown, sourceMessageId: string) {
    const input = parse(edits, raw);
    const resolved = input.edits.map((edit) => {
      const p = WorkspaceAccess.relative(edit.path);
      const sha =
        edit.expectedSha256 === undefined
          ? this.versions.get(pathKey(p))
          : edit.expectedSha256;
      if (sha === undefined)
        throw conflict(
          "inline_read_required",
          "Read " +
            p +
            " this turn before editing, or specify null only to create a new file.",
        );
      if (
        (sha === null) !== (edit.oldText === "") ||
        (sha === null && !edit.newText)
      )
        throw badRequest(
          "invalid_edit",
          "Creation requires null expectedSha256, empty oldText and nonempty newText. Replacements need exact original text.",
        );
      return { ...edit, path: p, expectedSha256: sha };
    });
    return {
      ...input,
      sourceMessageId: input.sourceMessageId ?? sourceMessageId,
      edits: resolved,
    };
  }
  read(raw: unknown) {
    this.current();
    const { files } = parse(ranges, raw);
    const sliceBudget = Math.floor(30000 / files.length);
    const results = files.map((item) => {
      const value = this.access.read(item.path, 0, maxFile);
      if (!value.exists || value.text === undefined) return value;
      const start = item.startLine ?? 1,
        end = item.endLine ?? start + 199;
      if (end < start)
        throw badRequest(
          "invalid_range",
          "endLine must be at least startLine.",
        );
      const lines = value.text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
      const offset = lines.slice(0, start - 1).join("").length;
      const section = lines.slice(start - 1, end).join("");
      const text = section.slice(0, sliceBudget);
      const result = {
        path: value.path,
        exists: true,
        sha256: value.sha256,
        bytes: value.bytes,
        startLine: start,
        totalLines: lines.length,
        offset,
        text,
        truncated: offset + text.length < value.text.length,
        ...(section.length > text.length
          ? { nextOffset: offset + text.length }
          : {}),
      };
      return result;
    });
    for (const value of results) this.remember(value);
    return results;
  }
  async search(raw: unknown, signal: AbortSignal) {
    const input = parse(search, raw);
    const normalize = (s: string) =>
      input.caseSensitive ? s : s.toLowerCase();
    const q = normalize(input.query),
      filter = normalize(input.pathFilter ?? "");
    const mode = input.mode ?? "content";
    if (mode === "content" && /[\r\n]/.test(q))
      throw badRequest("invalid_query", "Search for text on a single line.");
    const root = pathKey(WorkspaceAccess.listingPath(input.directory) ?? "");
    const pending: { name: string; dir: boolean; scopes: IgnoreScope[] }[] = [
      { name: "", dir: true, scopes: [] },
    ];
    const matches: { path: string; line?: number; text?: string }[] = [];
    let bytes = 0,
      examined = 0,
      skipped = 0,
      visited = 0;
    let next: { path: string; line: number } | undefined;
    const result = (more: boolean) => ({
      matches,
      examined,
      skipped,
      more,
      ...(more && next ? { next } : {}),
    });
    while (pending.length) {
      if (visited++ % 32 === 0) {
        await yieldTurn();
        signal.throwIfAborted();
        this.current();
      }
      const { name, dir, scopes } = pending.pop()!;
      if (dir) {
        const base = name ? name + "/" : "";
        const entries = this.access.entries(name || undefined);
        const inScope =
          !root ||
          pathKey(name) === root ||
          pathKey(name).startsWith(root + "/");
        let inherited = scopes;
        if (entries.some((e) => e.name === ".gitignore" && e.isFile())) {
          const ruleFile = this.access.read(base + ".gitignore", 0, maxFile);
          if (ruleFile.text)
            inherited = [
              ...scopes,
              {
                base,
                rules: ignore({ ignorecase: process.platform === "win32" }).add(
                  ruleFile.text,
                ),
              },
            ];
        }
        const children = entries
          .filter((e) => !e.isDirectory() || !ignored.has(e.name.toLowerCase()))
          .map((e) => ({
            name: base + e.name,
            dir: e.isDirectory(),
            scopes: inherited,
          }))
          .filter(
            (e) =>
              inScope ||
              (e.dir &&
                (root === pathKey(e.name) ||
                  root.startsWith(pathKey(e.name) + "/"))),
          )
          .filter((e) => !ignoredByProject(inherited, e.name, e.dir))
          .sort((a, b) =>
            compare(b.name + (b.dir ? "/" : ""), a.name + (a.dir ? "/" : "")),
          );
        if (pending.length + children.length > 50000 || visited > 100000)
          throw badRequest(
            "search_scope",
            "Choose a narrower directory for this search.",
          );
        for (const e of children) pending.push(e);
        continue;
      }
      if (
        input.after &&
        (name < input.after.path ||
          (name === input.after.path &&
            (mode === "paths" || !input.after.line)))
      )
        continue;
      if (filter && !normalize(name).includes(filter)) continue;
      if (examined >= 5000 || bytes >= maxScan) return result(true);
      examined++;
      if (mode === "paths") {
        if (normalize(name).includes(q)) matches.push({ path: name });
      } else {
        let text: string;
        try {
          const f = this.access.readBytes(name, maxFile);
          bytes += f.bytes.length;
          if (f.bytes.includes(0)) {
            skipped++;
            next = { path: name, line: 0 };
            continue;
          }
          text = new TextDecoder("utf-8", { fatal: true }).decode(f.bytes);
        } catch (error) {
          if (
            error instanceof ServiceError ||
            error instanceof TypeError ||
            ["ENOENT", "EPERM", "EACCES"].includes(
              (error as NodeJS.ErrnoException).code ?? "",
            )
          ) {
            skipped++;
            next = { path: name, line: 0 };
            continue;
          }
          throw error;
        }
        let line = 0;
        for (const item of text.split("\n")) {
          line++;
          if (input.after?.path === name && line <= input.after.line) continue;
          const index = normalize(item).indexOf(q);
          if (index < 0) continue;
          const left = Math.max(0, index - 90);
          matches.push({
            path: name,
            line,
            text:
              (left ? "…" : "") +
              item.slice(left, left + 350).trimEnd() +
              (item.length > left + 350 ? "…" : ""),
          });
          if (matches.length >= (input.limit ?? 30)) {
            next = { path: name, line };
            return result(true);
          }
        }
      }
      next = { path: name, line: 0 };
      if (matches.length >= (input.limit ?? 30))
        return result(pending.length > 0);
    }
    return result(false);
  }
}
