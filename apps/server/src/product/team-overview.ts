import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type {
  OverviewMemberSubagents,
  OverviewSubagent,
  OverviewSubagentStatus,
  TeamOverview,
  TeamWorkspaceChanges,
  TranscriptItem,
  WorkspaceChangedFile,
} from "@team/contracts/product";
import { notFound } from "../api/errors.js";
import { memberConversation } from "./member-conversation.js";
import type { ProductStore } from "./product.js";
import type { TeamRuntime } from "../runtime/core/engine.js";

const GIT_TIMEOUT_MS = 2000;
const GIT_MAX_BUFFER = 256 * 1024;
const MAX_REPORTED_FILES = 24;

function hashTone(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

function cleanSnippet(value?: string): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 72);
}

function deriveStatus(items: TranscriptItem[]): OverviewSubagentStatus {
  if (items.some((item) => item.status === "running")) return "running";
  if (items.some((item) => item.status === "failed")) return "failed";
  if (items.some((item) => item.status === "interrupted")) return "interrupted";
  if (items.some((item) => item.status === "completed")) return "completed";
  return "unknown";
}

export function aggregateSubagents(
  items: TranscriptItem[],
  owner: { id: string; name: string; kind: "host" | "member" },
): OverviewSubagent[] {
  const byThread = new Map<string, TranscriptItem[]>();
  for (const item of items) {
    if (!item.nativeThreadId) continue;
    const list = byThread.get(item.nativeThreadId);
    if (list) list.push(item);
    else byThread.set(item.nativeThreadId, [item]);
  }
  const results: OverviewSubagent[] = [];
  for (const [threadId, groupItems] of byThread) {
    const status = deriveStatus(groupItems);
    const first = groupItems[0];
    const last = groupItems[groupItems.length - 1];
    const shortId = threadId.slice(-6);
    const title =
      cleanSnippet(first?.title) ||
      cleanSnippet(first?.text) ||
      `Subagent #${shortId}`;
    const latestHint =
      cleanSnippet(last?.title) || cleanSnippet(last?.text) || "";
    results.push({
      id: threadId,
      shortId,
      ownerId: owner.id,
      ownerName: owner.name,
      ownerKind: owner.kind,
      title,
      latestHint: latestHint === title ? "" : latestHint,
      status,
      isFinished:
        status === "completed" ||
        status === "failed" ||
        status === "interrupted",
      stepCount: groupItems.length,
      toneIndex: hashTone(threadId),
    });
  }
  return results;
}

type GitOutput =
  { state: "ok"; text: string } | { state: "outside" | "unavailable" };
function runGit(cwd: string, args: string[]): Promise<GitOutput> {
  return new Promise((resolve) => {
    try {
      execFile(
        "git",
        ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
        {
          cwd,
          env: {
            ...process.env,
            LC_ALL: "C",
            GIT_DIR: undefined,
            GIT_WORK_TREE: undefined,
            GIT_INDEX_FILE: undefined,
          },
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: GIT_MAX_BUFFER,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          if (!error || (args[0] === "check-ignore" && error.code === 1)) {
            resolve({ state: "ok", text: stdout });
          } else if (
            error.code === 128 &&
            /not a git repository/i.test(stderr)
          ) {
            resolve({ state: "outside" });
          } else {
            // A slow child, a corrupt index and capped output all mean unknown.
            // Send no subprocess error text or paths to the conversation.
            resolve({ state: "unavailable" });
          }
        },
      );
    } catch {
      resolve({ state: "unavailable" });
    }
  });
}

function parseNumstat(
  output: string | null,
  target: Map<string, { additions: number; deletions: number }>,
) {
  if (!output) return;
  const entries = output.split("\0");
  for (let i = 0; i < entries.length; i++) {
    const rawLine = entries[i];
    if (!rawLine) continue;
    const parts = rawLine.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    // With -z a rename has an empty path, then old and new names.
    let filePath = parts.slice(2).join("\t");
    if (!filePath) {
      i += 2;
      filePath = entries[i];
    }
    if (!filePath) continue;
    const prev = target.get(filePath);
    if (prev) {
      prev.additions += add;
      prev.deletions += del;
    } else {
      target.set(filePath, { additions: add, deletions: del });
    }
  }
}

function mapPorcelainStatus(xy: string): WorkspaceChangedFile["status"] {
  if (xy === "??") return "untracked";
  if (xy.includes("R")) return "renamed";
  if (xy.includes("D")) return "deleted";
  if (xy.includes("A")) return "added";
  return "modified";
}

const inspecting = new Map<string, Promise<TeamWorkspaceChanges>>();
export function inspectWorkspaceChanges(
  workspaceDir?: string,
): Promise<TeamWorkspaceChanges> {
  if (!workspaceDir) return inspectChanges();
  const current = inspecting.get(workspaceDir);
  if (current) return current;
  const job = inspectChanges(workspaceDir).finally(() =>
    inspecting.delete(workspaceDir),
  );
  inspecting.set(workspaceDir, job);
  return job;
}
async function inspectChanges(
  workspaceDir?: string,
): Promise<TeamWorkspaceChanges> {
  const empty: TeamWorkspaceChanges = {
    isGitRepo: false,
    dirtyCount: 0,
    additions: 0,
    deletions: 0,
    files: [],
  };
  if (!workspaceDir || !workspaceDir.trim()) return empty;
  const unavailable: TeamWorkspaceChanges = {
    ...empty,
    inspection: "unavailable",
  };
  try {
    if (!statSync(workspaceDir).isDirectory()) return unavailable;
  } catch {
    return unavailable;
  }

  // Root checkouts already identify the Git root. Only nested folders
  // need an extra process to scope porcelain paths to the chosen folder.
  let prefix = "";
  if (!existsSync(path.join(workspaceDir, ".git"))) {
    const prefixRaw = await runGit(workspaceDir, [
      "rev-parse",
      "--show-prefix",
    ]);
    if (prefixRaw.state !== "ok")
      return prefixRaw.state === "outside" ? empty : unavailable;
    prefix = prefixRaw.text.replace(/\r?\n$/, "");
  }
  const status = await runGit(workspaceDir, [
    "status",
    "--porcelain=v1",
    "-z",
    "-b",
    "--no-ahead-behind",
    "-uall",
    "--",
    ".",
  ]);
  if (status.state !== "ok") return unavailable;
  const lines = status.text.split("\0");
  const head = lines
    .shift()
    ?.replace(/^## /, "")
    .replace(/^(No commits yet on |Initial commit on )/, "")
    .split("...")[0];
  const branch = head?.startsWith("HEAD (") ? undefined : head;
  const files: WorkspaceChangedFile[] = [];
  let dirtyCount = 0,
    staged = false,
    unstaged = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length < 4) continue;
    const xy = line.slice(0, 2),
      name = line.slice(3);
    if (/[RC]/.test(xy)) i++;
    if (!name.startsWith(prefix)) continue;
    const filePath = name.slice(prefix.length);
    if (!filePath) continue;
    dirtyCount++;
    if (xy !== "??") {
      staged ||= xy[0] !== " ";
      unstaged ||= xy[1] !== " ";
    }
    if (files.length < MAX_REPORTED_FILES)
      files.push({
        path: filePath,
        status: mapPorcelainStatus(xy),
        additions: 0,
        deletions: 0,
      });
  }
  if (!dirtyCount && prefix) {
    const ignored = await runGit(workspaceDir, ["check-ignore", "--", "."]);
    if (ignored.state !== "ok") return unavailable;
    if (ignored.text) return empty;
  }
  let partial = false;
  const numstat = new Map<string, { additions: number; deletions: number }>();
  if (staged || unstaged) {
    const options = [
      "--relative",
      "--no-ext-diff",
      "--no-textconv",
      "--numstat",
      "-z",
      "--",
      ".",
    ];
    const stats = await Promise.all([
      ...(unstaged ? [runGit(workspaceDir, ["diff", ...options])] : []),
      ...(staged
        ? [runGit(workspaceDir, ["diff", "--cached", ...options])]
        : []),
    ]);
    partial = stats.some((diff) => diff.state !== "ok");
    if (!partial)
      for (const diff of stats)
        if (diff.state === "ok") parseNumstat(diff.text, numstat);
    for (const file of files) Object.assign(file, numstat.get(file.path));
  }
  let additions = 0;
  let deletions = 0;
  for (const stat of numstat.values()) {
    additions += stat.additions;
    deletions += stat.deletions;
  }

  return {
    isGitRepo: true,
    ...(partial ? { inspection: "partial" as const } : {}),
    ...(branch && branch !== "HEAD" ? { branch } : {}),
    dirtyCount,
    additions,
    deletions,
    files,
  };
}

export async function collectTeamOverview(
  runtime: TeamRuntime,
  product: ProductStore,
  teamId: string,
  options?: { chatId?: string },
): Promise<TeamOverview> {
  const snapshot = product.snapshot();
  const team = snapshot.teams.find((t) => t.id === teamId);
  if (!team) throw notFound("Team not found.");

  const chat =
    (options?.chatId
      ? snapshot.chats.find(
          (c) => c.id === options.chatId && c.teamId === teamId,
        )
      : undefined) ??
    snapshot.chats.find(
      (c) => c.id === team.mainChatId && c.teamId === teamId,
    ) ??
    snapshot.chats.find((c) => c.teamId === teamId);

  if (options?.chatId && chat?.id !== options.chatId)
    throw notFound("Conversation not found in this Team.");
  const hostItems: TranscriptItem[] = [];
  if (chat) {
    for (const msg of chat.messages) {
      if (msg.activity?.length) hostItems.push(...msg.activity);
    }
  }
  const hostSubagents = aggregateSubagents(hostItems, {
    id: `host:${teamId}`,
    name: "Host",
    kind: "host",
  });

  const activeMembers = snapshot.members.filter(
    (m) => m.teamId === teamId && m.id !== `host:${teamId}` && !m.removedAt,
  );
  const memberGroups: OverviewMemberSubagents[] = [];
  for (const member of activeMembers) {
    try {
      const conv = memberConversation(runtime, teamId, member.id);
      const items: TranscriptItem[] = [];
      for (const entry of conv.entries ?? []) {
        if (entry.items?.length) items.push(...entry.items);
      }
      const extracted = aggregateSubagents(items, {
        id: member.id,
        name: member.name,
        kind: "member",
      });
      if (!extracted.length) continue;
      const runningCount = extracted.filter((i) => !i.isFinished).length;
      memberGroups.push({
        memberId: member.id,
        memberName: member.name,
        runningCount,
        finishedCount: extracted.length - runningCount,
        items: extracted,
      });
    } catch {
      // Never fail the overview endpoint if a single member transcript is unavailable.
    }
  }

  const teamDeliveries = snapshot.deliveries.filter((d) => d.teamId === teamId);
  const artifactCount = teamDeliveries.reduce(
    (sum, d) => sum + (d.files?.length ?? 0) + (d.artifactIds?.length ?? 0),
    0,
  );

  const workspaceDir = team.independent
    ? undefined
    : chat?.workspace || snapshot.executions?.[teamId]?.settings?.workspace;
  const changes = await inspectWorkspaceChanges(workspaceDir);

  return {
    teamId,
    ...(chat?.id ? { chatId: chat.id } : {}),
    generatedAt: new Date().toISOString(),
    changes,
    deliveryCount: teamDeliveries.length,
    artifactCount,
    hostSubagents,
    memberGroups,
  };
}
