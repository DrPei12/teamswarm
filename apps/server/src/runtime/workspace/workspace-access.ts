import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { badRequest, conflict } from "../../api/errors.js";
import type { WorkspaceIdentity } from "../core/types.js";

// Direct reads, recursive discovery, inline writes and command diagnostics share
// this boundary. A file skipped by search must not be disclosed by a stack frame.
export const privateWorkspacePaths = [
  ".git", ".local", ".codex", ".codex-local", ".ssh", ".npmrc", ".netrc",
  ".aws", ".gnupg", ".credentials", ".credentials.json",
] as const;
const privateNames = new Set<string>(privateWorkspacePaths);
const protectedName = (name: string) => privateNames.has(name.toLowerCase()) || /^(?:node_modules|\.env(?:\..*)?)$/i.test(name);
const digest = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const canonical = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;

export function workspaceIdentity(directory: string): WorkspaceIdentity {
  const root = realpathSync(directory);
  const stat = lstatSync(root);
  if (!stat.isDirectory()) throw conflict("workspace_identity", "The workspace path must refer to a directory.");
  return { path: root, device: stat.dev, inode: stat.ino, createdAt: stat.birthtimeMs };
}

export function sameWorkspace(a: WorkspaceIdentity, b: WorkspaceIdentity): boolean {
  return canonical(a.path) === canonical(b.path) &&
    a.device === b.device && a.inode === b.inode && a.createdAt === b.createdAt;
}

/** This service is the only writer exposed to a bounded native member. */
export class WorkspaceAccess {
  readonly root: string;
  readonly writePaths: string[];
  constructor(workspace: string, writePaths: string[] = [], readonly protectedRoots: string[] = [],
    readonly preserve?: (bytes: Buffer) => void) {
    this.root = realpathSync(workspace);
    this.writePaths = [...new Set(writePaths.map((p) => WorkspaceAccess.relative(p, true)))];
  }
  static relative(value: string, directory = false): string {
    const normalized = value.replaceAll("\\", "/");
    const parts = normalized.replace(/\/$/, "").split("/");
    if (!value || path.isAbsolute(value) || normalized.startsWith("/") ||
      parts.some((p) => !p || p === "." || p === ".." || /[\x00-\x1f:*?<>|]/.test(p) || /[. ]$/.test(p) ||
        /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p) || protectedName(p)) ||
      (!directory && normalized.endsWith("/")))
      throw badRequest("invalid_workspace_path", "Use a relative project path outside private and runtime directories.");
    return normalized;
  }
  /** Only list operations may spell the workspace root as a directory. */
  static listingPath(value?: string): string | undefined {
    const directory = value?.replaceAll("\\", "/");
    if (directory === undefined || directory === "" || directory === "." || directory === "./") return undefined;
    // Strip only the conventional prefix/suffix. Never resolve ".." or collapse empty segments.
    const relative = directory.startsWith("./") ? directory.slice(2) : directory;
    return WorkspaceAccess.relative(relative, true).replace(/\/$/, "");
  }
  static overlaps(left: string, right: string): boolean {
    const a = canonical(left), b = canonical(right);
    return a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));
  }
  private protectedPath(absolute:string) {
    return this.protectedRoots.some(protectedRoot=>{
      const r=path.relative(path.resolve(protectedRoot),absolute);
      return r==="" || (!r.startsWith(".."+path.sep) && r!==".." && !path.isAbsolute(r));
    });
  }
  private file(value: string, writing = false): { relative: string; absolute: string } {
    const relative = WorkspaceAccess.relative(value);
    if (writing && !this.writePaths.some((p) => p.endsWith("/") ? canonical(relative).startsWith(canonical(p)) : canonical(relative) === canonical(p)))
      throw conflict("write_scope_denied", `This work cannot write ${relative}. Ask Host to assign that path to a production work.`);
    const absolute = path.join(this.root, ...relative.split("/"));
    if (this.protectedPath(absolute))
      throw conflict("protected_workspace_path", "Platform data and native session state are not project outputs.");
    let current = this.root;
    for (const segment of relative.split("/")) {
      current = path.join(current, segment);
      let linked = false;
      try { linked = lstatSync(current).isSymbolicLink(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (linked)
        throw conflict("workspace_link_denied", "Linked paths are not writable project boundaries.");
    }
    return { relative, absolute };
  }
  read(value: string, offset = 0, limit = 20000) {
    const { relative, absolute } = this.file(value);
    if (!existsSync(absolute)) return { path: relative, exists: false, sha256: null };
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw badRequest("workspace_file_size", "Read a UTF-8 file of at most 2 MiB.");
    const bytes = readFileSync(absolute);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { path: relative, exists: true, sha256: digest(bytes), bytes: bytes.length, text: text.slice(offset, offset + limit), offset, truncated: offset + limit < text.length };
  }
  list(value?: string) {
    const relative = WorkspaceAccess.listingPath(value);
    const directory = relative === undefined ? this.root : this.file(relative).absolute;
    return readdirSync(directory, { withFileTypes: true }).filter((e) => !protectedName(e.name) && !e.isSymbolicLink() && !this.protectedPath(path.join(directory,e.name)))
      .slice(0, 200).map((e) => ({ name: e.name, directory: e.isDirectory() }));
  }
  write(value: string, text: string, expectedSha256: string | null) {
    if (Buffer.byteLength(text, "utf8") > 2 * 1024 * 1024) throw badRequest("workspace_file_size", "Project text edits are limited to 2 MiB.");
    return this.writeBytes(value, Buffer.from(text, "utf8"), expectedSha256);
  }
  readBytes(value: string, limit = 10 * 1024 * 1024) {
    const { relative, absolute } = this.file(value);
    if (!existsSync(absolute)) throw badRequest("file_missing", "The file no longer exists.");
    const stat = lstatSync(absolute);
    if (!stat.isFile() || stat.size > limit) throw badRequest("workspace_file_size", "Open a file of at most 10 MiB.");
    const bytes = readFileSync(absolute);
    return { path: relative, bytes, sha256: digest(bytes) };
  }
  entries(value?: string) {
    const directory = value ? this.file(value).absolute : this.root;
    return readdirSync(directory, { withFileTypes: true }).filter((e) => !protectedName(e.name) && !e.isSymbolicLink() && (e.isDirectory() || e.isFile()) && !this.protectedPath(path.join(directory,e.name)));
  }
  currentHash(value: string, writing = false): string | null {
    const { absolute } = this.file(value,writing);
    if (!existsSync(absolute)) return null;
    return this.readBytes(value).sha256;
  }

  writeBytes(value: string, bytes: Buffer, expectedSha256: string | null) {
    if (bytes.length > 10 * 1024 * 1024) throw badRequest("workspace_file_size", "File edits are limited to 10 MiB.");
    const { relative, absolute } = this.file(value, true);
    const beforeBytes = existsSync(absolute) ? readFileSync(absolute) : null;
    const before = beforeBytes ? digest(beforeBytes) : null;
    if (before !== expectedSha256) throw conflict("file_changed", "Read the current file before editing; another change must be preserved.");
    if (before === digest(bytes)) return { path: relative, beforeSha256: before, sha256: before, bytes: bytes.length, unchanged: true };
    if (beforeBytes) this.preserve?.(beforeBytes);
    mkdirSync(path.dirname(absolute), { recursive: true });
    this.file(value, true);
    // Rename replaces the directory entry, so a hard-linked original is never modified in place.
    const temporary = path.join(path.dirname(absolute), `.teamswarm-write-${randomUUID()}`);
    try {
      writeFileSync(temporary, bytes, { flag: "wx", mode: existsSync(absolute) ? lstatSync(absolute).mode : 0o600 });
      this.file(value, true);
      if ((existsSync(absolute) ? digest(readFileSync(absolute)) : null) !== before)
        throw conflict("file_changed", "The file changed while preparing this edit.");
      renameSync(temporary, absolute);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return { path: relative, beforeSha256: before, sha256: digest(bytes), bytes: bytes.length };
  }

  removeBytes(value: string, expectedSha256: string) {
    const { absolute } = this.file(value, true);
    const current = this.readBytes(value);
    if (current.sha256 !== expectedSha256)
      throw conflict("file_changed", "The file changed after recovery was previewed.");
    this.preserve?.(current.bytes);
    this.file(value, true);
    if (this.readBytes(value).sha256 !== expectedSha256)
      throw conflict("file_changed", "The file changed while preparing recovery.");
    unlinkSync(absolute);
  }
  edit(value: string, oldText: string, newText: string, expectedSha256: string) {
    const edit = this.prepareEdit(value, oldText, newText, expectedSha256);
    return this.writeBytes(edit.path, edit.bytes, edit.sha256);
  }
  prepareEdit(value: string, oldText: string, newText: string, expectedSha256: string) {
    return this.prepareReplacements(value,[{oldText,newText,expectedSha256}]);
  }

  prepareReplacements(value:string, edits:{oldText:string; newText:string; expectedSha256:string | null}[]) {
    this.file(value, true);
    const current = this.readBytes(value, 2 * 1024 * 1024);
    if (!edits.length || edits.some(e=>current.sha256!==e.expectedSha256)) throw conflict("file_changed", "Read the current file before editing.");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(current.bytes);
    const ranges = edits.map(({oldText,newText})=>{
      const index = text.indexOf(oldText);
      if (!oldText || index < 0 || text.indexOf(oldText, index + 1) >= 0)
        throw conflict("edit_not_unique", "oldText must match exactly one location in the current file.");
      return { index, end:index+oldText.length, newText };
    }).sort((a,b)=>a.index-b.index);
    let output="",offset=0;
    for(const range of ranges){
      if(range.index<offset)throw conflict("edit_overlap","Replacement ranges must not overlap. Use the original file for all replacements.");
      output+=text.slice(offset,range.index)+range.newText;
      offset=range.end;
    }
    const bytes=Buffer.from(output+text.slice(offset));
    if (bytes.length > 2 * 1024 * 1024) throw badRequest("workspace_file_size", "Project text edits are limited to 2 MiB.");
    return { path: current.path, sha256: current.sha256, original: current.bytes, bytes };
  }
}
