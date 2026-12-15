import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Chat,
  Member,
  OverviewMemberSubagents,
  OverviewSubagent,
  OverviewSubagentStatus,
  TeamOverview,
  TeamWorkspaceChanges,
  TranscriptItem,
  Workspace,
} from "@team/contracts/product";
import { api } from "../../services/service";

export type SubagentStatus = OverviewSubagentStatus;
export type SubagentSummary = OverviewSubagent;
export type MemberSubagentGroup = OverviewMemberSubagents;

function hashTone(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

function deriveStatus(items: TranscriptItem[]): SubagentStatus {
  if (items.some((item) => item.status === "running")) return "running";
  if (items.some((item) => item.status === "failed")) return "failed";
  if (items.some((item) => item.status === "interrupted")) return "interrupted";
  if (items.some((item) => item.status === "completed")) return "completed";
  return "unknown";
}

function cleanSnippet(value?: string): string {
  if (!value) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 72);
}

export function extractSubagentsFromItems(
  items: TranscriptItem[],
  owner: { id: string; name: string; kind: "host" | "member" },
): SubagentSummary[] {
  const byThread = new Map<string, TranscriptItem[]>();
  for (const item of items) {
    if (!item.nativeThreadId) continue;
    const list = byThread.get(item.nativeThreadId);
    if (list) list.push(item);
    else byThread.set(item.nativeThreadId, [item]);
  }
  const results: SubagentSummary[] = [];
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

export function extractHostSubagents(chat?: Chat | null): SubagentSummary[] {
  if (!chat) return [];
  const allItems: TranscriptItem[] = [];
  for (const msg of chat.messages) {
    if (msg.activity?.length) {
      allItems.push(...msg.activity);
    }
  }
  return extractSubagentsFromItems(allItems, {
    id: `host:${chat.teamId}`,
    name: "Host",
    kind: "host",
  });
}

export function useTeamOverview(
  workspace: Workspace,
  teamId: string,
  chat?: Chat | null,
): {
  hostSubagents: SubagentSummary[];
  memberGroups: MemberSubagentGroup[];
  byOwnerId: Map<string, SubagentSummary[]>;
  changes: TeamWorkspaceChanges | null;
} {
  const localHostSubagents = useMemo(() => extractHostSubagents(chat), [chat]);

  const teamExecutionEvent = workspace.executions?.[teamId]?.latestEvent ?? 0;
  const chatId = chat?.id;
  const directory =
    chat?.workspace ?? workspace.executions?.[teamId]?.settings?.workspace;
  const independent = workspace.teams.find((t) => t.id === teamId)?.independent;
  const scope = JSON.stringify([teamId, chatId, directory, independent]);
  const memberSignature = useMemo(
    () =>
      workspace.members
        .filter(
          (m: Member) =>
            m.teamId === teamId && m.id !== `host:${teamId}` && !m.removedAt,
        )
        .map(
          (m) => `${m.id}:${m.status}:${m.sessionId ?? ""}:${m.workId ?? ""}`,
        )
        .join("|"),
    [workspace.members, teamId],
  );

  const [sample, setSample] = useState<{
    scope: string;
    value: TeamOverview;
  } | null>(null);
  const overview = sample?.scope === scope ? sample.value : null;
  const refresh = useRef<() => void>(() => {});

  // Continuous transcript updates share a single in-flight read. Collapse
  // invalidations while busy, then fetch the latest state once, including on
  // return to a previously hidden tab. A route switch aborts the old request.
  useEffect(() => {
    if (!teamId) return;
    const controller = new AbortController();
    const query = chatId ? "?chatId=" + encodeURIComponent(chatId) : "";
    let pending = false,
      active = false,
      timer: number | undefined,
      earliest = 0;
    const schedule = () => {
      if (controller.signal.aborted) return;
      pending = true;
      if (document.hidden || active || timer !== undefined) return;
      timer = window.setTimeout(
        async () => {
          timer = undefined;
          if (document.hidden || controller.signal.aborted) return;
          pending = false;
          active = true;
          // At most two background reads per second during streaming. Input
          // and the live activity list are driven by the main event channel.
          earliest = performance.now() + 500;
          try {
            const data = await api<TeamOverview>(
              "/product/teams/" +
                encodeURIComponent(teamId) +
                "/overview" +
                query,
              undefined,
              "GET",
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
            );
            if (
              !controller.signal.aborted &&
              data.teamId === teamId &&
              (!chatId || data.chatId === chatId)
            )
              setSample({ scope, value: data });
          } catch {
            // A failed refresh must not show another branch's files.
            if (!controller.signal.aborted) setSample(null);
          } finally {
            active = false;
            if (pending) schedule();
          }
        },
        Math.max(0, earliest - performance.now()),
      );
    };
    refresh.current = schedule;
    schedule();
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      refresh.current = () => {};
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [teamId, chatId, scope]);
  useEffect(
    () => refresh.current(),
    [chat?.messages.length, teamExecutionEvent, memberSignature],
  );

  const hostSubagents = useMemo(() => {
    if (localHostSubagents.length) return localHostSubagents;
    if (overview?.teamId === teamId) return overview.hostSubagents;
    return [];
  }, [localHostSubagents, overview, teamId]);

  const memberGroups = useMemo<MemberSubagentGroup[]>(() => {
    if (overview?.teamId === teamId) return overview.memberGroups;
    return [];
  }, [overview, teamId]);

  const byOwnerId = useMemo(() => {
    const map = new Map<string, SubagentSummary[]>();
    if (hostSubagents.length) map.set(`host:${teamId}`, hostSubagents);
    for (const group of memberGroups) {
      map.set(group.memberId, group.items);
    }
    return map;
  }, [hostSubagents, memberGroups, teamId]);

  const changes = overview?.teamId === teamId ? overview.changes : null;

  return { hostSubagents, memberGroups, byOwnerId, changes };
}

export const useTeamSubagents = useTeamOverview;
