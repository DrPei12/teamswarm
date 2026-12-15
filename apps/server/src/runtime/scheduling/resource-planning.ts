import { createHash } from "node:crypto";
import type { Attempt } from "../core/types.js";

/** Five-step allocation methodology grounded in equal-budget information gain and decoupled workbench/employee profiles. */
export const resourcePlanningGuidance = `Harnesses and connections are reusable across concurrent members with separate sessions; never apply fixed vendor rankings, required diversity, or member-count scaling by difficulty.
Check current.allocation.userCapabilities.preferences.instructions and current.members.items before deciding. Respect user constraints on who does the work and how it is verified. A single producer doing their own checks uses verification=self-check. If a second member must verify, set verification=independent at delegation and let coordination assign the reviewer once the work is submitted.
1. Probe first: when scope, coupling, root cause, or tests are unclear, use host_read_probe before spawning Workers; delegate only once writePaths, dependencies, and objective acceptanceCriteria/acceptanceEvidence are concrete.
2. Equal-budget regime & topology:
- Tier 0 (only when the inline tool is available): consider direct edits to <=2 existing text files (<=12 KB), no overlap/workflow, reversible self-check scope, and no inline_escalation_advised streak (3+ same-area turns or >3 files escalates to a Worker); probe multi-file discovery via host_read_probe first, then one short team_read_file for expectedSha256.
- Tier 1 (Single-Worker first): for shared_info or coupled/serial/tool-heavy work, concentrate budget on one well-matched Worker; never spawn multiple homogeneous Workers to freely debate over shared_info.
- Tier 2 (Explicitly partitioned multi-Worker): parallelize writers only with disjoint writePaths and frozen interface definitions; for partitioned_corpus breadth reads, assign disjoint readPartitions and one Hub; for split_facts_or_capabilities, pair complementary workbenches. Encode topology and dependsOn upfront.
- Tier 3 (Strong reviewer & phase switching): assign a distinct read-only Reviewer (rigor >= producer) for cross-module/core/high-risk work; adapt topology by phase; use self-check for small reversible edits.
3. Continuity & vitality: reuse healthy compatible members; rotate aging/rotate_recommended members to fresh sessions; spawn new members only for concurrency, independent review, or distinct domains.
4. Workbench × Employee × Effort × Policy: match observed capabilities (os_sandbox, native_check_receipts, browser_use/computer_use/vision_multimodal, session_resume—never treat unverified/unavailable_on_os as available) and weightClass against team_device_resources. Follow user > observed (>=5 terminal samples, weighing first-pass rate and medianTotalTokens by taskShape) > seed_prior; keep unknown prices/quotas unknown. Send only supported effort tiers by irreversibility × reasoning depth (low/medium/high/xhigh) and escalate on failure feedback. Align with priority and vitalityMode.
5. Provenance: call team_allocation_candidates when comparing candidates; record selectionReason and allocationDecision (taskShape, informationRegime, partitionBasis, non-empty guardrailOverrides justifications). Persist durable preferences with sourceMessageIds.`;

export const ALLOCATION_POLICY_VERSION = createHash("sha256")
  .update(resourcePlanningGuidance)
  .digest("hex")
  .slice(0, 16);

/** Bounded native observations for a decision, preserving unknown cost and usage scope. */
export function executionObservation(attempt: Attempt) {
  const usage = attempt.usage;
  const values = usage?.last && typeof usage.last === "object"
    ? usage.last as Record<string, unknown> : usage;
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const started = Date.parse(attempt.startedAt);
  const finished = attempt.finishedAt ? Date.parse(attempt.finishedAt) : NaN;
  return {
    attemptId: attempt.id, memberId: attempt.memberId, status: attempt.status,
    actual: attempt.actual, at: attempt.startedAt,
    elapsedMs: Number.isFinite(finished - started) && finished >= started ? finished - started : null,
    usage: {
      scope: usage?.last ? "native_last" : usage?.cumulative === true ? "attempt_cumulative" : "reported",
      inputTokens: number(values?.inputTokens), outputTokens: number(values?.outputTokens),
      totalTokens: number(values?.totalTokens), reportedCost: number(values?.cost),
      currency: typeof values?.currency === "string" ? values.currency : null,
    },
  };
}
