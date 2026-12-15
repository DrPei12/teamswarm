import { createHash } from "node:crypto";
import { WorkspaceAccess } from "../workspace/workspace-access.js";
import type { OutcomeSpecification } from "@team/contracts/runtime";

/** Match only a complete, unambiguous contract at dispatch, before checking
 * evidence or computing the responsibility fingerprint. Never match by similarity. */
export function exactOutcomeKeys(
  criteria: OutcomeSpecification["criteria"],
  assignment: { acceptanceCriteria: string[]; outcomeCriteria?: string[]; reviewOf?: string | null; continuationOf?: string; workflowNodeKey?: string },
): string[] | undefined {
  if (assignment.outcomeCriteria !== undefined || assignment.workflowNodeKey ||
      assignment.reviewOf || assignment.continuationOf || !criteria.length ||
      criteria.length !== assignment.acceptanceCriteria.length) return;
  const unmatched = new Set(assignment.acceptanceCriteria);
  if (unmatched.size !== criteria.length || criteria.some(({text}) => !unmatched.delete(text))) return;
  return criteria.map(({key}) => key);
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const set = (values: string[] = []) => [...new Set(values)].sort();
/** Compare responsibility, evidence and authority separately from presentation text. */
export function delegationIdentity(input: Record<string, any>) {
  const paths = input.writePaths?.map((p: string) => {
    const relative = WorkspaceAccess.relative(p, true);
    return process.platform === "win32" ? relative.toLowerCase() : relative;
  });
  const contract = {
    memberId: input.memberId, acceptanceCriteria: set(input.acceptanceCriteria),
    acceptanceEvidence: input.acceptanceEvidence?.slice().sort((a: any, b: any) => a.criterion.localeCompare(b.criterion)) ?? null,
    contextRefs: set(input.contextRefs),
    ...(input.definitionScope === "selected" ? { definitionScope: "selected" } : {}),
    ...(input.outcomeCriteria?.length ? { outcomeCriteria: set(input.outcomeCriteria) } : {}),
    ...(input.workflowNodeKey ? { workflowNodeKey: input.workflowNodeKey } : {}),
    ...(input.isolatedSubspaces ? { isolatedSubspaces: true } : {}),
    ...(input.skillMounts?.length ? { skillMounts: input.skillMounts } : {}),
    ...(input.mcpMounts?.length ? { mcpMounts: input.mcpMounts } : {}),
    inputs: set(input.inputArtifactIds), dependsOn: set(input.dependsOn),
    reviewOf: input.reviewOf ?? null, verification: input.verification ?? "independent",
    continuationOf: input.continuationOf ?? null, writePaths: paths ? set(paths) : null,
    executionRequirements: Object.fromEntries(Object.entries(input.executionRequirements ?? {}).filter(([,v]) => v).sort()),
    workspaceMode: input.workspaceMode ?? "isolated", publicationMode: input.publicationMode ?? "automatic", integratesWorkIds: set(input.integratesWorkIds), permissions: input.permissions ?? null,
  };
  return {
    key: input.responsibilityKey ?? (paths?.length
      ? `owned:${digest({ paths: set(paths), continuationOf: contract.continuationOf })}` : undefined),
    contract: digest(contract),
    fingerprint: digest({ ...contract, title: input.title.trim(), instructions: input.instructions.trim() }),
  };
}
