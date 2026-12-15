import { z } from "zod";
import { deliverable } from "../collaboration/collaboration-records.js";
import type { TeamRuntime } from "../core/engine.js";
import { successfulCommand } from "../harness/command-observations.js";
import type { InlineEditPlan } from "./host-inline-edits.js";
import type {
  Acceptance,
  ArtifactVersion,
  Attempt,
  Run,
  Work,
} from "../core/types.js";
import {
  WorkspaceAccess,
  workspaceIdentity,
  sameWorkspace,
} from "../workspace/workspace-access.js";

export const claimTypes = [
  "assigned",
  "changed",
  "published",
  "tested",
  "accepted",
  "delivered",
] as const;
export const claims = z
  .object({
    effects: z.array(z.enum(claimTypes)).max(claimTypes.length),
    files: z.array(z.string().min(1).max(2048)).max(128),
  })
  .strict();
export type HostClaims = z.infer<typeof claims>;

// Only the application may construct these facts. Model output is a list of
// claims to check, never a grant or a source of file paths to open.
export interface HostFacts {
  assigned: number;
  files: string[];
  /** Shared workspace bytes confirmed in a submitted candidate, not yet accepted. */
  pendingSharedFiles?: string[];
  accepted: number;
  checks: number;
  delivered: boolean;
  pending: number;
  verificationPending?: boolean;
}

type Scope = {
  production: Work[];
  inline?: InlineEditPlan;
  ready: boolean;
  hostWorkId?: string;
};
type Runtime = Pick<TeamRuntime, "store" | "history" | "workflows" | "records">;

function passedChecks(
  runtime: Runtime,
  teamId: string,
  attemptId: string,
  ids: string[],
) {
  if (!ids.length) return 0;
  const find = runtime.store.db.prepare(
    "SELECT data FROM runtime_events WHERE team_id=? AND attempt_id=? AND id=? AND type='execution.item'",
  );
  let found = 0;
  for (const id of new Set(ids)) {
    const event = find.get(teamId, attemptId, id);
    if (event && successfulCommand(JSON.parse(String(event.data)))) found++;
  }
  return found;
}

// Command receipts can survive a report-only retry. A later batch invalidates
// earlier checks even if it touched a different file. Never count a Worker
// event, a stale approval, or a check against a different project Run.
export function hostCommands(
  runtime: Runtime,
  run: Pick<Run, "id" | "teamId">,
  workId: string,
  editId: string | null,
) {
  const rows = runtime.store.db
    .prepare(
      `SELECT e.data FROM runtime_events e
  JOIN runtime_approvals p ON p.team_id=e.team_id AND p.id=json_extract(e.data,'$.hostCheck.approvalId')
  WHERE e.team_id=? AND e.work_id=? AND e.type='execution.item'
    AND json_extract(e.data,'$.hostCheck.runId')=?
    AND coalesce(json_extract(e.data,'$.hostCheck.purpose'),'verification')='verification'
    AND json_extract(e.data,'$.hostCheck.editId') IS ?
    AND json_extract(p.data,'$.status')='accepted' AND json_extract(p.data,'$.tool')='team_host_check'
    AND json_extract(p.data,'$.workId')=e.work_id AND json_extract(p.data,'$.attemptId')=e.attempt_id
  ORDER BY e.sequence`,
    )
    .all(run.teamId, workId, run.id, editId);
  // Keep the latest result of each verification on this version. An unrelated
  // successful check cannot resolve another check's failure.
  const latest = new Map<
    string,
    { command: string; output?: string; exitCode?: number | null }
  >();
  for (const row of rows) {
    const entry = JSON.parse(String(row.data));
    if (entry.type !== "commandExecution" || !entry.command) continue;
    latest.delete(entry.command);
    latest.set(entry.command, entry);
  }
  const entries = [...latest.values()];
  const failed = entries.filter((entry) => !successfulCommand(entry));
  const requested =
    !!editId &&
    (rows.length > 0 ||
      !!runtime.store.db
        .prepare(
          `SELECT 1 FROM runtime_events WHERE team_id=? AND work_id=? AND
      ((type='host.review_constraint' AND json_extract(data,'$.verificationQuoteSha256') IS NOT NULL)
      OR (type='execution.item' AND json_extract(data,'$.hostCheck.runId')=? AND coalesce(json_extract(data,'$.hostCheck.purpose'),'verification')='verification')) LIMIT 1`,
        )
        .get(run.teamId, workId, run.id));
  return {
    passed: entries.length - failed.length,
    verified: entries.filter(successfulCommand),
    pending: requested && (!entries.length || failed.length > 0),
    failed: failed.map((entry) => entry.command),
    // A retry should resume at the last unresolved check, even if another passed later.
    resumeFrom: failed.at(-1) ?? entries.at(-1),
  };
}

function sameVersions(ids: readonly string[], versions: readonly string[]) {
  return (
    ids.length === versions.length &&
    new Set(ids).size === ids.length &&
    versions.every((id) => ids.includes(id)) &&
    new Set(versions).size === versions.length
  );
}

function acceptance(runtime: Runtime, work: Work) {
  const rows = runtime.store.db
    .prepare(
      "SELECT data FROM runtime_acceptances WHERE team_id=? AND json_extract(data,'$.workId')=? ORDER BY rowid DESC",
    )
    .all(work.teamId, work.id);
  for (const row of rows) {
    const verdict = JSON.parse(String(row.data)) as Acceptance;
    if (
      verdict.verdict !== "accepted" ||
      verdict.reviewerMemberId === work.memberId ||
      verdict.requirementId !== work.requirementId ||
      !sameVersions(verdict.artifactIds, work.artifactIds)
    )
      continue;
    const attempt = runtime.store.get<Attempt>(
      "attempts",
      work.teamId,
      verdict.reviewerAttemptId,
    );
    const review = runtime.store.get<Work>(
      "works",
      work.teamId,
      attempt.workId,
    );
    if (
      review.reviewOf === work.id &&
      review.attemptId === verdict.reviewerAttemptId &&
      sameVersions(review.inputs, verdict.artifactIds) &&
      review.memberId === verdict.reviewerMemberId &&
      attempt.memberId === review.memberId &&
      attempt.config.access === "read-only"
    )
      return verdict;
  }
}

/** Called after inference and before the Host transcript and native result commit. */
export function hostFacts(runtime: Runtime, run: Run, scope: Scope): HostFacts {
  const { inline } = scope;
  const teamId = run.teamId;
  const branch = runtime.history.forRun(run);
  const active = scope.production.filter(
    (w) => w.status !== "superseded" && !w.invalidatedByNodeId,
  );
  const facts: HostFacts = {
    assigned: active.length,
    files: [],
    accepted: 0,
    checks: 0,
    delivered: false,
    pending: 0,
  };
  const published = new Map<string, string>();
  const submitted = new Map<string, string>();
  const current = new Map(
    runtime.records
      .outputs(teamId, branch.id)
      .map((o) => [o.path, o.current.artifactId]),
  );
  const isInline =
    inline?.state === "published" &&
    inline.branchId === branch.id &&
    inline.sourceMessageId === run.sourceMessageId;
  if (isInline) {
    for (const file of inline.files) published.set(file.path, file.id);
  }
  for (const work of active) {
    if (
      !work.attemptId ||
      !runtime.history.isCurrent(work, work.attemptId) ||
      !runtime.workflows.current(work)
    ) {
      facts.pending++;
      continue;
    }
    if (!deliverable(work)) {
      facts.pending++;
      // A shared editor changes source bytes before the verdict. Keep that
      // observation separate from delivery and from private worktree edits.
      if (work.workspaceMode === "shared" && work.status === "submitted") {
        for (const id of work.artifactIds) {
          const v = runtime.store.get<ArtifactVersion>("artifacts", teamId, id);
          if (
            v.workId === work.id &&
            v.attemptId === work.attemptId &&
            v.requirementId === work.requirementId &&
            v.path !== "@result" &&
            !v.path.startsWith(".local/")
          )
            submitted.set(v.path, v.sha256);
        }
      }
      continue;
    }
    if (work.status === "accepted") {
      const verdict = acceptance(runtime, work);
      if (!verdict) {
        facts.pending++;
        continue;
      }
      facts.accepted++;
      facts.checks += passedChecks(
        runtime,
        teamId,
        verdict.reviewerAttemptId,
        verdict.criteria.flatMap((c) =>
          c.passed && c.evidenceType === "native_check"
            ? c.evidenceEventIds
            : [],
        ),
      );
    } else {
      facts.checks += passedChecks(
        runtime,
        teamId,
        work.attemptId,
        work.selfChecks?.flatMap((c) => c.evidenceEventIds) ?? [],
      );
    }
    if (
      work.workspaceMode === "isolated" &&
      work.publication?.state !== "published"
    )
      continue;
    for (const id of work.artifactIds) {
      const artifact = runtime.store.get<ArtifactVersion>(
        "artifacts",
        teamId,
        id,
      );
      if (
        artifact.path !== "@result" &&
        !artifact.path.startsWith(".local/") &&
        (current.get(artifact.path) === id || !published.has(artifact.path))
      )
        published.set(artifact.path, id);
    }
  }
  if (published.size || submitted.size) {
    let files: WorkspaceAccess;
    try {
      const workspace = runtime.history.workspace(branch);
      if (
        isInline &&
        !sameWorkspace(workspaceIdentity(workspace), inline.workspace)
      )
        return facts;
      files = new WorkspaceAccess(workspace, [], [runtime.store.teams.dataDir]);
    } catch {
      return facts; // The source directory may have been removed since publication.
    }
    for (const [path, sha256] of submitted) {
      try {
        if (files.readBytes(path).sha256 === sha256)
          (facts.pendingSharedFiles ??= []).push(path);
      } catch {
        /* A missing candidate cannot back a claim about current files. */
      }
    }
    for (const [path, id] of published) {
      if (current.get(path) !== id) continue;
      const artifact = runtime.store.get<ArtifactVersion>(
        "artifacts",
        teamId,
        id,
      );
      try {
        if (files.readBytes(path).sha256 === artifact.sha256)
          facts.files.push(path);
      } catch {
        // Missing, replaced or unreadable files provide no evidence of delivery.
      }
    }
  }
  const hostId = scope.hostWorkId ?? inline?.workId;
  if (
    hostId &&
    (!inline ||
      (isInline &&
        [...inline.files].every((f) => facts.files.includes(f.path))))
  ) {
    const checks = hostCommands(runtime, run, hostId, inline?.id ?? null);
    if (!checks.failed.length) facts.checks += checks.passed;
    if (isInline && checks.pending) facts.verificationPending = true;
  }
  facts.delivered =
    scope.ready &&
    !facts.pending &&
    !facts.verificationPending &&
    (isInline || active.some(deliverable)) &&
    (!inline || isInline) &&
    published.size === facts.files.length;
  return facts;
}

function canonical(path: string) {
  const relative = path.replaceAll("\\", "/").replace(/^\.\//, "");
  return process.platform === "win32" ? relative.toLowerCase() : relative;
}

export function unsupportedClaims(report: HostClaims, facts: HostFacts) {
  const missing = new Set<string>();
  const files = new Set(facts.files.map(canonical));
  if (
    !report.effects.includes("published") &&
    !report.effects.includes("delivered") &&
    !report.effects.includes("accepted")
  )
    for (const path of facts.pendingSharedFiles ?? [])
      files.add(canonical(path));
  if (report.files.some((p) => !files.has(canonical(p))))
    missing.add("file_version");
  for (const effect of report.effects) {
    if (
      (effect === "changed" && !files.size) ||
      (effect === "published" && !facts.files.length) ||
      (effect === "assigned" && !facts.assigned) ||
      (effect === "tested" && !facts.checks) ||
      (effect === "accepted" && !facts.accepted) ||
      (effect === "delivered" && !facts.delivered)
    )
      missing.add(effect);
  }
  return [...missing];
}
