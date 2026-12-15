import { createHash } from "node:crypto";
import { badRequest, conflict } from "../../api/errors.js";
import type { AcceptanceEvidence, ExecutionRequirements, Requirement, Work } from "../core/types.js";

export const MAX_ACCEPTANCE_CRITERIA = 100;

export function bindOutcomeChecks(
  requirement: Requirement,
  checks: {key: string; evidenceType: "native_check" | "review_judgment"}[],
  selected?: string[],
) {
  if (!requirement.outcome || requirement.id !== requirement.outcomeRequirementId)
    throw conflict("outcome_changed", "Use keys from the outcome established for this request, or supply exact acceptance criteria.");
  const keys = checks.map(c => c.key);
  if (new Set(keys).size !== keys.length || selected && (selected.length !== keys.length ||
      new Set(selected).size !== keys.length || selected.some(key => !keys.includes(key))))
    throw conflict("outcome_criteria_mismatch", "Select each agreed key once. Explicit outcomeCriteria must name the same keys.");
  const statements = new Map(requirement.outcome.specification.criteria.map(item => [item.key, item.text]));
  const acceptanceEvidence = checks.map(({key, evidenceType}) => {
    const criterion = statements.get(key);
    if (!criterion) throw conflict("outcome_criterion_unknown", "Use exact keys from this request's outcome.");
    return {criterion, evidenceType};
  });
  return {outcomeCriteria:keys, acceptanceEvidence, acceptanceCriteria:acceptanceEvidence.map(c => c.criterion)};
}

/** Resolve references against the assigned version. A literal statement always
 * wins, and the normal evidence validator still checks order and completeness. */
export function expandCriterionRefs<T extends {criterion: string}>(
  work: Work, requirement: Requirement, checks: T[],
): T[] {
  const defined = requirement.outcome?.specification.criteria;
  if (work.requirementId !== requirement.id || !defined || !work.outcomeCriteria?.length) return checks;
  return checks.map(check => {
    if (!check.criterion.startsWith("outcome:") || work.acceptanceCriteria.includes(check.criterion)) return check;
    const key = check.criterion.slice("outcome:".length);
    const criterion = defined.find(item => item.key === key)?.text;
    if (!criterion || !work.outcomeCriteria!.includes(key) || !work.acceptanceCriteria.includes(criterion))
      throw conflict("outcome_criterion_unknown", "Only a key bound to this producer and criterion can be referenced.");
    return {...check, criterion};
  });
}

export function evidenceFor(work: Pick<Work, "acceptanceCriteria" | "acceptanceEvidence">): AcceptanceEvidence[] {
  return work.acceptanceCriteria.map((criterion, index) => ({
    criterion,
    evidenceType: work.acceptanceEvidence?.[index]?.criterion === criterion &&
      ["review_judgment", "native_check"].includes(work.acceptanceEvidence[index].evidenceType)
      ? work.acceptanceEvidence[index].evidenceType : "unresolved",
  }));
}

export function bindEvidence(criteria: string[], declared?: AcceptanceEvidence[], base?: Work): AcceptanceEvidence[] {
  if (new Set(criteria).size !== criteria.length || criteria.some(criterion => !criterion.trim()))
    throw badRequest("invalid_evidence_contract", "Acceptance criteria must be distinct, nonempty exact statements.");
  if (criteria.length > MAX_ACCEPTANCE_CRITERIA)
    throw badRequest("criteria_limit", "Split further acceptance criteria into explicitly assigned work.");
  if (declared && (declared.length !== criteria.length || declared.some((entry, index) =>
    entry.criterion !== criteria[index] || !["review_judgment", "native_check"].includes(entry.evidenceType))))
    throw badRequest("invalid_evidence_contract", "Declare review_judgment or native_check for every exact criterion, in order.");
  const prior = base ? evidenceFor(base) : [];
  const result = criteria.map((criterion, index) => ({ criterion,
    evidenceType: declared?.[index].evidenceType ?? prior.find(entry => entry.criterion === criterion)?.evidenceType ?? "unresolved",
  } as AcceptanceEvidence));
  for (const entry of prior) {
    const next = result.find(item => item.criterion === entry.criterion);
    if ((entry.evidenceType !== "review_judgment" && !next) ||
        (entry.evidenceType === "native_check" && next?.evidenceType !== "native_check"))
      throw conflict("evidence_contract_weakened", "Continue every pinned execution or unresolved criterion without weakening it. Changed requirements need explicitly replaced work.");
  }
  return result;
}

export function resolvedEvidence(work: Work): AcceptanceEvidence[] {
  const evidence = evidenceFor(work);
  if (evidence.some(entry => entry.evidenceType === "unresolved"))
    throw conflict("evidence_contract_unresolved", "The Host must classify each unresolved criterion with team_set_acceptance_evidence from the original requirements before verification can finish.");
  return evidence;
}

export function reviewRequirements(target: Work, requested?: ExecutionRequirements): ExecutionRequirements | undefined {
  if (!resolvedEvidence(target).some(entry => entry.evidenceType === "native_check")) return requested;
  if (requested?.nativeCommands === false)
    throw conflict("evidence_contract_weakened", "This work requires native command evidence; select a capable reviewer without disabling nativeCommands.");
  return { ...requested, nativeCommands: true };
}

export function reviewEvidenceContext(review: Work, target: Work): string {
  return createHash("sha256").update(JSON.stringify({
    reviewId: review.id, targetId: target.id, targetAttemptId: target.attemptId,
    ...(target.candidateSnapshotId ? { candidateSnapshotId: target.candidateSnapshotId } : {}),
    ...(target.definitionScope ? { definitionScope: target.definitionScope } : {}),
    artifactIds: target.artifactIds, acceptanceEvidence: evidenceFor(target),
    instructionsRevision: review.reviewInstructionsRevision ?? 1,
  })).digest("hex");
}
