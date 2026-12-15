import type { HostExecution, Message, TranscriptItem } from "@team/contracts/product";
import type { Attempt, Member, Run, Work } from "@team/contracts/runtime";
import type { TeamRuntime } from "../runtime/core/engine.js";
import { transcriptItems } from "./member-conversation.js";
import { redact } from "../runtime/permissions/redact.js";

/** A later coordination turn can finish the same run under a different
 * Work ID. A per-work revision alone would still allow a stale retry. */
export function settledFollowup(work: Work, run: Run): work is Work & { status: "failed" | "interrupted" } {
  return run.state === "completed" && work.runId === run.id && work.kind === "host-followup" &&
    !work.interaction && (work.status === "failed" || work.status === "interrupted");
}

/** Read execution facts without writing synthetic assistant speech or changing ownership. */
export function hostExecution(runtime: TeamRuntime, work: Work, run: Run, attempt?: Attempt): HostExecution {
  const status = attempt ? runtime.store.attemptWorkStatus(work, attempt) : work.status;
  const facts = attempt ? runtime.store.db.prepare(
    "SELECT type,data FROM runtime_events WHERE attempt_id=? AND type LIKE 'work.%' ORDER BY sequence",
  ).all(attempt.id).map(row => ({ type: String(row.type), data: JSON.parse(String(row.data)) })) : [];
  const failures = facts.filter(f => typeof f.data.error === "string" && f.data.error);
  const stopping = failures.find(f => f.type === "work.stopping");
  const stoppingError = typeof stopping?.data.error === "string" ? stopping.data.error : undefined;
  const rawLast = failures.at(-1)?.data.error ?? (work.attemptId === attempt?.id || !attempt ? work.error : undefined);
  const last = typeof rawLast === "string" && rawLast ? rawLast : undefined;
  const error = stoppingError ?? last;
  const trouble = ["failed", "interrupted", "recovery_required", "rejected", "superseded"].includes(status);
  const infrastructureFault = facts.find(f => f.type === "work.infra_blocked")?.data.cause as HostExecution["infrastructureFault"];
  return {
    workId: work.id,
    revision: work.revision,
    ...(run.hostOnly && run.state==="superseded" && status==="superseded"?{adjusted:true}:{}),
    actionable: !settledFollowup(work, run) && (!attempt ? !work.attemptId : work.attemptId === attempt.id),
    ...(attempt ? { attemptId: attempt.id, executionStatus: attempt.status } : {}),
    sourceMessageId: run.sourceMessageId,
    status,
    startedAt: attempt?.startedAt ?? work.updatedAt ?? work.createdAt,
    ...(attempt?.finishedAt ? { finishedAt: attempt.finishedAt } : {}),
    ...(trouble && error ? { error: redact(error, attempt?.config.credentialEnv ?? null) } : {}),
    ...(trouble && last && error !== last ? { detail: redact(last, attempt?.config.credentialEnv ?? null) } : {}),
    ...(infrastructureFault ? { infrastructureFault } : {}),
  };
}

/** Each receipt belongs to the durable page containing its original user message. */
export function projectHostExecutions(input: {
  runtime: TeamRuntime;
  teamId: string;
  conversationId: string;
  sourceMessageIds: Set<string>;
  olderRecovery?: HostExecution[];
  messages: Message[];
  works: Work[];
  runs: Run[];
  members: Member[];
  attempts: Attempt[];
}): Message[] {
  const { runtime, messages } = input;
  // Check all durable replies, not only the current 50-message page.
  const delivered = new Set(runtime.store.db.prepare(
    "SELECT client_request_id FROM messages WHERE conversation_id=? AND client_request_id LIKE 'runtime:%'",
  ).all(input.conversationId).map(row => String(row.client_request_id).slice(8)));
  const hostIds = new Set(input.members.filter(m => m.kind === "host").map(m => m.id));
  const runs = new Map(input.runs.filter(r => r.conversationId === input.conversationId).map(r => [r.id, r]));
  // Only read archived attempts for reports visible on this page. A report
  // and its originating prompt can be on opposite sides of a page boundary.
  const reportRuns = new Map(input.works.filter(w => (w.kind === "host-followup" || (runs.get(w.runId)?.hostOnly && hostIds.has(w.memberId))) &&
    w.status === "submitted" && w.attemptId && runs.get(w.runId)?.state === "completed")
    .map(w => ["runtime:" + w.attemptId, w.runId]));
  const reports = new Map<string, Message>();
  for (const message of messages) {
    const id = message.receiptId && reportRuns.get(message.receiptId);
    if (id) reports.set(id, message);
  }
  const earlier = new Map<string, TranscriptItem[]>();
  for (const work of input.works) {
    const run = runs.get(work.runId);
    if (!run || !hostIds.has(work.memberId)) continue;
    if (settledFollowup(work, run)) {
      if (!reports.has(run.id)) continue;
      const attempt = input.attempts.find(a => a.id === work.attemptId);
      const receipt = hostExecution(runtime, work, run, attempt);
      const log = earlier.get(run.id) ?? [];
      log.push({
        id: "coordination:" + (attempt?.id ?? work.id), kind: "status", status: work.status,
        title: work.status === "failed" ? "Earlier coordination failed" : "Earlier coordination interrupted",
        text: "", ...(receipt.error ? { output: receipt.error } : {}),
      });
      earlier.set(run.id, log);
      continue;
    }
    if (run.hostOnly && reports.has(run.id) && work.status === "submitted") {
      // Keep earlier operations available with the final answer, not as live
      // failure cards suggesting another retry of the completed assignment.
      const log=earlier.get(run.id)??[];
      for(const attempt of input.attempts.filter(a=>a.workId===work.id && a.id!==work.attemptId && !delivered.has(a.id))){
        const receipt=hostExecution(runtime,work,run,attempt);
        const earlierAttemptId = attempt.id;
        log.push({
          id: "prior:" + attempt.id, kind: "status", title: "Earlier attempt", text: "", earlierAttemptId,
          status: attempt.status === "interrupted" ? "interrupted" : "failed",
          ...(receipt.error ? {output: receipt.error} : {}),
        });
        for (const item of transcriptItems(runtime, attempt)) {
          if (item.kind !== "message") log.push({ ...item, earlierAttemptId });
        }
      }
      if(log.length)earlier.set(run.id,log);
      continue;
    }
    const onPage = input.sourceMessageIds.has(run.sourceMessageId);
    if (!onPage) {
      if (work.status === "recovery_required" && input.olderRecovery) {
        const attempt = input.attempts.find(a => a.id === work.attemptId);
        input.olderRecovery.push(hostExecution(runtime, work, run, attempt));
      }
      continue;
    }
    const background = work.kind === "host-followup" || work.kind === "collaboration";
    if (background && !["failed", "interrupted", "recovery_required"].includes(work.status)) continue;
    const attempts = input.attempts.filter(a => a.workId === work.id && (!background || a.id === work.attemptId));
    for (const attempt of attempts) {
      if (delivered.has(attempt.id)) continue;
      const execution = hostExecution(runtime, work, run, attempt);
      if (!input.olderRecovery && execution.status === "recovery_required") execution.actionable = false;
      const items = transcriptItems(runtime, attempt);
      const output = runtime.store.db.prepare(
        "SELECT data FROM runtime_events WHERE attempt_id=? AND type='execution.partial_output' ORDER BY sequence DESC LIMIT 1",
      ).get(attempt.id);
      const text = output ? String(JSON.parse(String(output.data)).text ?? "") : items.filter(i => !i.nativeThreadId && i.kind === "message" && i.phase !== "commentary").map(i => i.text).join("\n\n");
      const deltas = !items.length && !text ? runtime.store.db.prepare(
        "SELECT data FROM runtime_events WHERE attempt_id=? AND type='message.delta' ORDER BY sequence",
      ).all(attempt.id).map(row => String(JSON.parse(String(row.data)).delta ?? "")).join("") : "";
      messages.push({
        id: `stream:${attempt.id}`,
        receiptId: `execution:${attempt.id}`,
        text: redact(text || deltas, attempt.config.credentialEnv),
        files: [],
        role: "host",
        createdAt: Date.parse(attempt.startedAt),
        pending: ["running", "stopping"].includes(attempt.status),
        execution,
        activity: items.filter(i => !!i.nativeThreadId || i.kind !== "message" || i.phase === "commentary"),
      });
    }
    if (!work.attemptId) {
      messages.push({
        id: `queued:${work.id}`,
        text: "", files: [], role: "host",
        createdAt: Date.parse(work.updatedAt ?? work.createdAt),
        pending: false,
        execution: hostExecution(runtime, work, run),
        activity: [],
      });
    }
  }
  for (const [runId, history] of earlier) {
    const resolved = reports.get(runId);
    if (resolved) resolved.activity = [...history, ...(resolved.activity ?? [])];
  }
  return messages.sort((a, b) => a.createdAt - b.createdAt);
}

const clip = (value: string, limit: number) =>
  value.length <= limit ? value : value.slice(0, limit) + "…";

/** Host turns in this conversation that ended without a reply since the last delivered one.
 * Bounded facts for the next turn's input: what was asked, why it stopped, the last partial
 * text, and which commands and files it had reached. Nothing here is inferred or summarized by a model. */
export function unfinishedHostTurns(runtime: TeamRuntime, run: Run, currentAttemptId: string, limit = 2) {
  const store = runtime.store;
  const hosts = new Set(store.list<Member>("members", run.teamId).filter(m => m.kind === "host").map(m => m.id));
  const activeMessages = new Set(store.db.prepare("SELECT id FROM messages WHERE conversation_id=? AND retired_by IS NULL").all(run.conversationId).map(row=>String(row.id)));
  const runs = new Map(store.list<Run>("runs", run.teamId).filter(r => r.conversationId === run.conversationId && activeMessages.has(r.sourceMessageId)).map(r => [r.id, r]));
  const works = new Map(store.list<Work>("works", run.teamId)
    .filter(w => runs.has(w.runId) && hosts.has(w.memberId) && w.kind !== "host-followup" && w.kind !== "collaboration")
    .map(w => [w.id, w]));
  const attempts = store.list<Attempt>("attempts", run.teamId).filter(a => works.has(a.workId) && a.id !== currentAttemptId);
  const reply = store.db.prepare("SELECT 1 FROM messages WHERE conversation_id=? AND client_request_id=?");
  const replied = attempts.map(a => !!reply.get(run.conversationId, `runtime:${a.id}`)).lastIndexOf(true);
  return attempts.slice(replied + 1)
    .filter(a => ["failed", "interrupted", "recovery_required"].includes(store.attemptWorkStatus(works.get(a.workId)!, a)))
    .slice(-limit)
    .map(attempt => {
      const work = works.get(attempt.workId)!, source = runs.get(work.runId)!;
      const execution = hostExecution(runtime, work, source, attempt);
      const items = transcriptItems(runtime, attempt);
      const output = store.db.prepare(
        "SELECT data FROM runtime_events WHERE attempt_id=? AND type='execution.partial_output' ORDER BY sequence DESC LIMIT 1",
      ).get(attempt.id);
      const text = output ? String(JSON.parse(String(output.data)).text ?? "")
        : items.filter(i => !i.nativeThreadId && i.kind === "message").map(i => i.text).join("\n\n");
      const commands = items.filter(i => i.kind === "command");
      const unsuccessful = (i: typeof commands[number]) => i.status !== "completed" || (i.exitCode != null && i.exitCode !== 0);
      const files = [...new Set(items.flatMap(i => i.changes?.map(c => c.path) ?? []))];
      return redact({
        attemptId: attempt.id,
        sourceMessageId: source.sourceMessageId,
        request: clip(work.instructions, 400),
        status: execution.status,
        ...(execution.error ? { cause: clip(execution.error, 400) } : {}),
        startedAt: attempt.startedAt,
        ...(attempt.finishedAt ? { endedAt: attempt.finishedAt } : {}),
        ...(text.trim() ? { lastText: text.length > 1200 ? "…" + text.slice(-1200) : text } : {}),
        commands: {
          total: commands.length,
          unsuccessful: commands.filter(unsuccessful).length,
          // The most recent commands show where the turn stopped.
          recent: commands.slice(-6).map(i => ({
            command: clip(i.title || i.text, 200),
            status: i.status,
            ...(i.exitCode != null ? { exitCode: i.exitCode } : {}),
          })),
        },
        ...(files.length ? { changedFiles: files.slice(0, 20), changedFileCount: files.length } : {}),
      }, attempt.config.credentialEnv);
    });
}
