import type {
  ConversationEntry,
  Exchange,
  MemberConversation,
  ModelReceiptSummary,
  TranscriptItem,
} from "@team/contracts/product";
import type {
  Attempt,
  Member,
  ModelRequestReceipt,
  Run,
  TeamExchange,
  Work,
} from "@team/contracts/runtime";
import type { TeamRuntime } from "../runtime/core/engine.js";
import { codexDisplayItem } from "../runtime/harness/codex-items.js";
import { threadOf } from "../runtime/collaboration/collaboration-records.js";
import { canKeepCurrentPublication } from "../runtime/workspace/file-write-set.js";
import { contextWindowUsage, sessionRotationSummary } from "./product-context.js";

/** A branch exchange is attached to a work thread only after an actual participation record. */
function durableExchanges(runtime: TeamRuntime, teamId: string): Exchange[] {
  const works = runtime.store.list<Work>("works", teamId);
  const members = runtime.store.list<Member>("members", teamId);
  const mapId = (id: string) =>
    members.find((m) => m.id === id)?.kind === "host" ? `host:${teamId}` : id;
  const participation = new Map<string, Set<string>>();
  const include = (exchangeId: string, workId: string) => {
    const ids = participation.get(exchangeId) ?? new Set<string>();
    ids.add(workId);
    participation.set(exchangeId, ids);
  };
  for (const row of runtime.store.db
    .prepare(
      "SELECT work_id,data FROM runtime_events WHERE team_id=? AND type IN ('exchange.read','exchange.headers_delivered') ORDER BY sequence",
    )
    .all(teamId)) {
    if (!row.work_id) continue;
    const data = JSON.parse(String(row.data));
    for (const id of data.exchangeIds ?? [data.exchangeId])
      if (typeof id === "string") include(id, String(row.work_id));
  }
  for (const work of works)
    if (work.collaborationExchangeId)
      include(work.collaborationExchangeId, work.id);
  return runtime.store.list<TeamExchange>("exchanges", teamId).flatMap((e) => {
    const messages = runtime.communication.messages(e);
    include(e.id, e.originWorkId);
    for (const message of messages) include(e.id, message.workId);
    const participantWorkIds = [...participation.get(e.id)!];
    return messages.map((message): Exchange => {
      const recipientId =
        message.senderId === e.initiatorId ? e.recipientId : e.initiatorId;
      const recipientWorks = works.filter(
        (w) => w.memberId === recipientId && participantWorkIds.includes(w.id),
      );
      const target =
        new Set(recipientWorks.map(threadOf)).size === 1
          ? recipientWorks.at(-1)
          : undefined;
      const read =
        runtime.communication.seen(e, recipientId) >= message.sequence;
      const active =
        !message.late &&
        !["resolved", "cancelled", "declined"].includes(e.status) &&
        messages.filter((m) => m.senderId !== recipientId).at(-1)?.id === message.id &&
        !messages.some((m) => m.senderId === recipientId && m.sequence > message.sequence) &&
        recipientWorks.some((w) => w.status === "running");
      return {
        id: message.id,
        workId: target?.id,
        sourceWorkId: message.workId,
        targetWorkId: target?.id,
        participantWorkIds,
        exchangeId: e.id,
        source: mapId(message.senderId),
        target: mapId(recipientId),
        content: message.content,
        createdAt: Date.parse(message.createdAt),
        kind: "message",
        status: read ? "delivered" : active ? "processing" : "queued",
        active,
        messageKind: message.kind,
        exchangeStatus: e.status,
        commitment: e.commitment,
        readByRecipient: read,
        late: message.late,
      };
    });
  });
}

export function transcriptItems(
  runtime: TeamRuntime,
  attempt: Attempt,
): TranscriptItem[] {
  const records = runtime.store.db
    .prepare(
      "SELECT type,data FROM runtime_events WHERE attempt_id=? AND type IN ('transcript.item','transcript.delta','execution.item') ORDER BY sequence",
    )
    .all(attempt.id);
  const items = new Map<string, TranscriptItem>();
  for (const row of records) {
    const data = JSON.parse(String(row.data));
    const id = String(data.id);
    if (row.type === "transcript.delta") {
      const item: TranscriptItem = items.get(id) ?? {
        id,
        kind: data.kind,
        text: "",
        status: "running",
        nativeThreadId: data.nativeThreadId,
        parentThreadId: data.parentThreadId,
      };
      if (data.field === "output") {
        const output = (item.output ?? "") + String(data.delta ?? "");
        item.output = output.slice(0, 65536);
        item.truncated ||= output.length > 65536;
      } else item.text += String(data.delta ?? "");
      items.set(id, item);
    } else if (row.type === "transcript.item") {
      const previous = items.get(id);
      const { replaceText, ...item } = data;
      items.set(id, {
        ...previous,
        ...item,
        text: replaceText ? data.text ?? "" : data.text || previous?.text || "",
      });
    } else {
      const item = codexDisplayItem(
        { ...data, aggregatedOutput: data.aggregatedOutput ?? data.output },
        !["running", "inProgress"].includes(data.status),
      );
      if (item) {
        if (data.nativeOutcome === "failed") item.status = "failed";
        if (data.nativeOutcome === "cancelled") item.status = "interrupted";
        if (data.nativeOutcome === "unknown") item.status = "unknown";
        const previous = items.get(id);
        if (item.kind === "tool" && previous?.kind === "tool") {
          // Older Codex completion events omitted identity and arguments. The
          // matching lifecycle receipt is authoritative for those fields.
          item.toolName ??= previous.toolName ?? (previous.title?.split(" / ").at(-1));
          if (item.title === "Tool" && previous.title) item.title = previous.title;
          if (!item.text) item.text = previous.text;
          if (!item.output && previous.output) item.output = previous.output;
        }
        items.set(id, { ...previous, ...item, nativeThreadId: data.nativeThreadId ?? previous?.nativeThreadId, parentThreadId: data.parentThreadId ?? previous?.parentThreadId });
      }
    }
  }
  const settled = !!attempt.finishedAt || ["unknown", "recovery_required"].includes(attempt.status);
  return [...items.values()].map((item) =>
    item.status === "running" && settled
      ? {
          ...item,
          status: attempt.status === "completed" && item.kind === "message"
            ? "completed"
            : attempt.status === "interrupted" ? "interrupted" : "unknown",
        }
      : item,
  );
}

export function communicationExchanges(
  runtime: TeamRuntime,
  teamId: string,
): Exchange[] {
  const members = runtime.store.list<Member>("members", teamId);
  const mapId = (id: string) =>
    members.find((m) => m.id === id)?.kind === "host" ? `host:${teamId}` : id;
  const assignments: Exchange[] = runtime.store
    .list<Work>("works", teamId)
    .filter(
      (w) =>
        !w.interaction &&
        w.kind !== "collaboration" &&
        members.find((m) => m.id === w.memberId)?.kind !== "host",
    )
    .map((w) => ({
      id: `assignment:${w.id}`,
      workId: w.id,
      source: `host:${teamId}`,
      target: w.memberId,
      content: w.instructions,
      createdAt: Date.parse(w.createdAt),
      kind: "assignment",
      status: w.attemptId
        ? "delivered"
        : ["failed", "superseded"].includes(w.status)
          ? "failed"
          : "queued",
    }));
  return [
    ...new Map(
      [
        ...assignments,
        ...runtime.correspondence
          .list(teamId)
          .filter((m) => m.senderId !== "user")
          .map((m): Exchange => ({
            id: m.id,
            workId: m.targetWorkId ?? m.workId,
            sourceWorkId: m.sourceWorkId,
            targetWorkId: m.targetWorkId ?? m.workId,
            source: mapId(m.senderId),
            target: mapId(m.recipientId),
            content: m.content,
            createdAt: Date.parse(m.createdAt),
            kind: "message",
            status: m.status,
            active:
              m.status === "processing" &&
              !!m.workId &&
              runtime.store.get<Work>("works", teamId, m.workId).status ===
                "running",
            replyTo: m.replyTo,
          })),
        ...durableExchanges(runtime, teamId),
      ].map((exchange) => [exchange.id, exchange]),
    ).values(),
  ].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function memberConversation(
  runtime: TeamRuntime,
  teamId: string,
  memberId: string,
  options: {
    before?: string;
    anchor?: string;
    limit?: number;
    workId?: string;
  } = {},
): MemberConversation {
  const member = runtime.correspondence.member(teamId, memberId);
  const members = runtime.store.list<Member>("members", teamId);
  const name = (id: string) =>
    id === "user" ? "You" : id === "system" ? "TeamSwarm" : (members.find((m) => m.id === id)?.name ?? "Host");
  const selected = options.workId
    ? runtime.store.get<Work>("works", teamId, options.workId)
    : undefined;
  const teamWorks = runtime.store.list<Work>("works", teamId);
  const works = teamWorks.filter(
      (w) =>
        w.memberId === member.id &&
        (!selected || threadOf(w) === threadOf(selected)),
    );
  const attempts = runtime.store
    .list<Attempt>("attempts", teamId)
    .filter((a) => works.some((w) => w.id === a.workId));
  const infraFaultByWork = new Map<string, ModelRequestReceipt["fault"]>();
  if (works.length) {
    for (const row of runtime.store.db
      .prepare(
        "SELECT work_id, data FROM runtime_events WHERE team_id=? AND type='work.infra_blocked' AND work_id IN (SELECT value FROM json_each(?)) ORDER BY sequence",
      )
      .all(teamId, JSON.stringify(works.map((w) => w.id))) as {
      work_id: string;
      data: string;
    }[]) {
      try {
        const cause = JSON.parse(row.data)?.cause as
          | ModelRequestReceipt["fault"]
          | undefined;
        if (cause) infraFaultByWork.set(row.work_id, cause);
      } catch {
        /* Ignore malformed historical event payloads. */
      }
    }
  }
  const entries: ConversationEntry[] = [];
  const messages = runtime.correspondence.list(teamId);
  for (const work of works) {
    const sourceRun = work.continuationOf
      ? runtime.store.get<Run>("runs", teamId, work.runId)
      : undefined;
    const source = sourceRun
      ? runtime.store.teams
          .getConversationDetail(teamId, sourceRun.conversationId)
          ?.messages.find((m) => m.id === sourceRun.sourceMessageId)?.content
      : undefined;
    const continuationMail =
      work.continuationOf &&
      messages.some(
        (m) =>
          m.senderId === "user" &&
          m.threadId === threadOf(work) &&
          m.targetWorkId === work.continuationOf &&
          m.content === source,
      );
    if (!work.interaction && work.kind !== "collaboration" && !continuationMail)
      entries.push({
        id: `assignment:${work.id}`,
        createdAt: Date.parse(work.createdAt),
        role: "incoming",
        sender: member.kind === "host" ? "You" : "Host",
        text: work.instructions,
        status: work.attemptId ? "delivered" : "queued",
      });
    const workAttempts = attempts.filter((a) => a.workId === work.id);
    for (const attempt of workAttempts) {
      const ended = !!attempt.finishedAt;
      entries.push({
        id: `attempt:${attempt.id}`,
        error:
          attempt.id === work.attemptId ? (work.error ?? undefined) : undefined,
        createdAt: Date.parse(attempt.startedAt),
        role: "assistant",
        sender: member.name,
        text:
          ended && attempt.id === work.attemptId
            ? ((work.status === "waiting"
                ? work.continuation?.summary
                : work.result) ?? "")
            : "",
        status: runtime.store.attemptWorkStatus(work, attempt),
        ...(attempt.id === work.attemptId &&
        (infraFaultByWork.get(work.id) ||
          (attempt.modelRequest?.status === "rejected" && attempt.modelRequest.fault))
          ? {
              infrastructureFault:
                infraFaultByWork.get(work.id) ??
                (attempt.modelRequest?.status === "rejected"
                  ? attempt.modelRequest.fault
                  : undefined),
            }
          : {}),
        ...(!member.removedAt && attempt.id === work.attemptId && ["failed", "interrupted", "recovery_required"].includes(work.status)
          ? { retryWorkId: work.id } : {}),
        ...(attempt.id === work.attemptId && work.publication ? {
          publication: {
            workId: work.id, revision: work.revision, state: work.publication.state,
            appliedPaths: work.publication.appliedPaths, error: work.publication.error,
            ...(canKeepCurrentPublication(work.publication) ? { keepCurrentAllowed: true } : {}),
          },
        } : {}),
        elapsedMs: ended
          ? Date.parse(attempt.finishedAt!) - Date.parse(attempt.startedAt)
          : undefined,
        runtime: {
          harness: attempt.config.harness,
          model: String(
            attempt.actual?.model ?? attempt.config.model ?? "",
          ),
          effort: String(
            attempt.actual?.requestedTurnEffort ??
              attempt.actual?.threadEffort ??
              attempt.config.effort ??
              "Default",
          ),
        },
      });
    }
    if (!workAttempts.length && work.error && !work.interaction?.messageIds.some(id => messages.some(m => m.id === id)))
      entries.push({
        id: `error:${work.id}`,
        createdAt: Date.parse(work.updatedAt),
        role: "assistant",
        sender: member.name,
        text: work.error,
        status: "failed",
        ...(infraFaultByWork.get(work.id)
          ? { infrastructureFault: infraFaultByWork.get(work.id) }
          : {}),
        ...(!member.removedAt &&
        ["failed", "interrupted", "recovery_required"].includes(work.status)
          ? { retryWorkId: work.id }
          : {}),
      });
  }
  for (const message of messages.filter(
    (m) =>
      (m.senderId === member.id || m.recipientId === member.id) &&
      (!selected ||
        m.threadId === threadOf(selected) ||
        works.some((w) => w.id === m.workId || w.id === m.sourceWorkId)),
  )) {
    entries.push({
      id: message.id,
      createdAt: Date.parse(message.createdAt),
      role: message.recipientId === member.id ? "incoming" : "outgoing",
      sender: name(message.senderId),
      recipient: name(message.recipientId),
      text: message.content,
      status: message.status,
      exchangeId: message.id,
    });
    if (message.error) {
      const failedWork = works.filter(w => ["failed", "interrupted", "rejected"].includes(w.status) &&
        (w.id === message.workId || w.interaction?.messageIds.includes(message.id))).at(-1);
      entries.push({
        id: `error:${message.id}`,
        createdAt: Date.parse(message.createdAt) + 1,
        role: "assistant",
        sender: member.name,
        text: failedWork?.error ?? message.error,
        status: "failed",
        ...(failedWork && infraFaultByWork.get(failedWork.id)
          ? { infrastructureFault: infraFaultByWork.get(failedWork.id) }
          : {}),
        ...(!member.removedAt && failedWork ? { retryWorkId: failedWork.id } : {}),
      });
    }
  }
  const memberKey = member.kind === "host" ? `host:${teamId}` : member.id;
  for (const message of durableExchanges(runtime, teamId).filter(
    (m) =>
      (m.source === memberKey || m.target === memberKey) &&
      (!selected || works.some((w) => m.participantWorkIds?.includes(w.id))),
  )) {
    if (entries.some((entry) => entry.id === message.id)) continue;
    entries.push({
      id: message.id,
      createdAt: message.createdAt,
      role: message.target === memberKey ? "incoming" : "outgoing",
      sender: name(message.source),
      recipient: name(message.target),
      text: message.content,
      status: message.status,
      exchangeId: message.exchangeId,
      messageKind: message.messageKind,
      exchangeStatus: message.exchangeStatus,
      commitment: message.commitment,
      readByRecipient: message.readByRecipient,
      late: message.late,
    });
  }
  entries.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const limit = Math.min(300, Math.max(20, options.limit ?? 60));
  const end = options.before
    ? entries.findIndex((e) => e.id === options.before)
    : entries.length;
  let start = Math.max(0, (end < 0 ? entries.length : end) - limit);
  let finish = end < 0 ? entries.length : end;
  if (options.anchor) {
    const index = entries.findIndex((e) => e.id === options.anchor);
    if (index >= 0 && index < start) {
      start = Math.max(0, index - 12);
      finish = Math.min(entries.length, start + limit);
    }
  }
function attemptModelReceipts(
  runtime: TeamRuntime,
  teamId: string,
  attemptId: string,
): ModelReceiptSummary[] {
  const rows = runtime.store.db
    .prepare(
      "SELECT data FROM runtime_events WHERE team_id=? AND attempt_id=? AND type IN ('model.request','subagent.model.request') ORDER BY sequence DESC LIMIT 24",
    )
    .all(teamId, attemptId) as { data: string }[];
  return rows.reverse().flatMap((row) => {
    try {
      const r = JSON.parse(row.data) as Partial<ModelRequestReceipt>;
      if (!r || !r.status) return [];
      const summary: ModelReceiptSummary = {
        status: r.status,
        ...(r.role ? { role: r.role } : {}),
        ...(r.targetModel ? { targetModel: r.targetModel } : {}),
        ...(r.compressedBytes !== undefined ? { compressedBytes: r.compressedBytes } : {}),
        ...(r.prunedReasoningCount ? { prunedReasoningCount: r.prunedReasoningCount } : {}),
        ...(r.queueWaitMs ? { queueWaitMs: r.queueWaitMs } : {}),
        ...(r.fault ? { fault: r.fault } : {}),
        ...(r.nativeThreadId ? { nativeThreadId: r.nativeThreadId } : {}),
        ...(r.parentThreadId ? { parentThreadId: r.parentThreadId } : {}),
      };
      return [summary];
    } catch {
      return [];
    }
  });
}

  // Read potentially large event streams only for attempts visible on this page.
  const workById = new Map(works.map((w) => [w.id, w]));
  const page = entries.slice(start, finish).map((entry) => {
    if (!entry.id.startsWith("attempt:")) return entry;
    const attempt = attempts.find((a) => `attempt:${a.id}` === entry.id)!;
    const items = transcriptItems(runtime, attempt);
    const rotation = sessionRotationSummary(runtime.store.db, attempt);
    const decision =
      attempt.allocation?.decision ?? workById.get(attempt.workId)?.allocationDecision;
    const receipts = attemptModelReceipts(runtime, teamId, attempt.id);
    return {
      ...entry,
      ...(rotation ? { sessionRotation: rotation } : {}),
      ...(decision ? { allocationDecision: decision } : {}),
      ...(attempt.nativeNodes?.length ? { nativeNodes: attempt.nativeNodes } : {}),
      ...(receipts.length ? { modelReceipts: receipts } : {}),
      text:
        items
          .filter((i) => !i.nativeThreadId && i.kind === "message" && i.phase !== "commentary")
          .map((i) => i.text)
          .join("\n\n") || entry.text,
      items: items.filter(
        (i) => !!i.nativeThreadId || i.kind !== "message" || i.phase === "commentary",
      ),
    };
  });
  attachDeliveryHistory(runtime, teamId, page, teamWorks, messages);
  const current = attempts.at(-1);
  const settings = runtime.store.settings(teamId);
  const mode = member.sessionLongevityMode ?? settings?.sessionLongevityMode ?? "standard";
  const health = current && runtime.store.vitality.inspect(current);
  const context = contextWindowUsage(runtime.store.db, current?.config ?? member.config, current, undefined, {
    mode,
    ...(health?.complete && health.compactionCount > 0 ? { compactionCount: health.compactionCount } : {}),
  });
  return {
    memberId,
    workId: selected?.id,
    entries: page,
    ...(context ? { context } : {}),
    hasMore: start > 0,
    hasNewer: finish < entries.length,
    before: start,
    canSend: !member.removedAt && works.length > 0 && !!runtime.store.settings(teamId),
  };
}

/**
 * Pre-start failures in old workspaces have a work event but no native attempt.
 * Keep retry outcomes attached to the original message even after it is delivered.
 */
function attachDeliveryHistory(
  runtime: TeamRuntime, teamId: string, page: ConversationEntry[], works: Work[],
  messages: {id: string}[],
) {
  const entries = new Map(page.filter(e => e.exchangeId === e.id).map(e => [e.id, e]));
  if (!entries.size) return;
  const messageIds = messages.filter(m => entries.has(m.id)).map(m => m.id);
  if (!messageIds.length) return;
  const prestart = new Map<string, string[]>();
  for (const work of works) {
    const ids = work.interaction?.messageIds.filter(id => entries.has(id));
    if (ids?.length) {
      prestart.set(work.id, ids);
    }
  }
  const rows = runtime.store.db.prepare(
    `SELECT id, work_id, type, data, created_at, sequence FROM runtime_events
       WHERE team_id=? AND type='work.failed' AND attempt_id IS NULL AND work_id IN (SELECT value FROM json_each(?))
     UNION ALL
     SELECT id, work_id, type, data, created_at, sequence FROM runtime_events
       WHERE team_id=? AND type IN ('communication.failed','communication.settled')
         AND json_extract(data,'$.messageId') IN (SELECT value FROM json_each(?))
     ORDER BY sequence`,
  ).all(teamId, JSON.stringify([...prestart.keys()]), teamId, JSON.stringify(messageIds));
  type Outcome = NonNullable<ConversationEntry["deliveryHistory"]>[number];
  const histories = new Map<string, Outcome[]>();
  const recordedFailures = new Map<string, string>();
  for (const row of rows) {
    const workId = String(row.work_id), data = JSON.parse(String(row.data));
    const ids = row.type === "work.failed" ? prestart.get(workId) ?? [] : [data.messageId];
    for (const id of ids) {
      if (!entries.has(id)) continue;
      const pair = workId + "/" + id;
      // failBeforeStart records communication.failed immediately after work.failed for the same failure.
      if (row.type === "communication.failed") {
        const previous = recordedFailures.get(pair);
        recordedFailures.delete(pair);
        if (previous && previous === data.error) continue;
      } else if (row.type === "work.failed" && typeof data.error === "string") {
        recordedFailures.set(pair, data.error);
      } else recordedFailures.delete(pair);
      const status = row.type === "communication.settled" ? data.status : "failed";
      if (status !== "delivered" && status !== "failed") continue;
      const history = histories.get(id) ?? [];
      history.push({ id: String(row.id), createdAt: Date.parse(String(row.created_at)), status,
        ...(typeof data.error === "string" && data.error ? {error: data.error} : {}) });
      histories.set(id, history);
    }
  }
  for (const [id, history] of histories) {
    if (history.length > 1 && history.some(entry => entry.status === "failed"))
      entries.get(id)!.deliveryHistory = history;
  }
}
