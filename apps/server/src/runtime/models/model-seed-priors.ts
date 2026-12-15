import type { ModelBehavioralTraits } from "@team/contracts/allocation";

export interface ModelSeedPriorEntry extends ModelBehavioralTraits {
  family: string;
  match: RegExp;
  modalities: ("text" | "vision" | "audio" | "pdf")[];
}

/** Editable built-in behavioral seed priors (source: "seed_prior").
 * Users can override any entry with userProfile or disable via disableSeedPrior. */
export const MODEL_SEED_PRIORS: readonly ModelSeedPriorEntry[] = [
  {
    family: "gpt-codex",
    match: /(?:^|\/|-)(?:gpt|codex|o[134](?:-|$))/i,
    strengths: [
      "Strict logical reasoning and edge-case verification",
      "Methodical debugging and independent review rigor",
      "Structured multi-file patches and command-driven verification",
    ],
    tendencies: [
      "Thorough and cautious; in very long sessions watch for conservative micro-stepping",
    ],
    avoidWhen: [
      "Avoid unnecessarily high effort on trivial single-line edits where low/medium suffices",
    ],
    modalities: ["text", "vision"],
  },
  {
    family: "claude",
    match: /(?:^|\/|-)claude/i,
    strengths: [
      "Coherent end-to-end module implementation and complex refactoring",
      "Frontend UI aesthetics, layout craft and interaction polish",
      "Sustained long-horizon code navigation with lower compaction fatigue",
    ],
    tendencies: [
      "High initiative across large edits; anchor exact writePaths and acceptance boundaries",
    ],
    modalities: ["text", "vision", "pdf"],
  },
  {
    family: "gemini",
    match: /(?:^|\/|-)gemini/i,
    strengths: [
      "Divergent architecture exploration and multi-option brainstorming",
      "Broad multimodal inspection and ultra-long codebase reading",
      "Rapid large-block edits in low-senescence sessions",
    ],
    tendencies: [
      "Expansive ideation; pin explicit interface contracts and acceptance criteria early",
    ],
    modalities: ["text", "vision", "audio", "pdf"],
  },
  {
    family: "deepseek-qwen",
    match: /(?:^|\/|-)(?:deepseek|qwen|kimi|glm)/i,
    strengths: [
      "Cost-effective standard implementation and structured tool loops",
      "Fast turnaround for scoped module work, tests and read-only scans",
    ],
    tendencies: [
      "Verify protocol-specific thinking/effort support before relying on deep reasoning tiers",
    ],
    modalities: ["text"],
  },
];

export function seedPriorForModel(
  model: string | null | undefined,
): (ModelBehavioralTraits & { family: string; editable: true; source: "seed_prior" }) | null {
  if (!model || !model.trim()) return null;
  const entry = MODEL_SEED_PRIORS.find((item) => item.match.test(model));
  if (!entry) return null;
  return {
    family: entry.family,
    strengths: [...entry.strengths],
    tendencies: [...entry.tendencies],
    ...(entry.avoidWhen?.length ? { avoidWhen: [...entry.avoidWhen] } : {}),
    editable: true,
    source: "seed_prior",
  };
}

export function inferredModalitiesForModel(
  model: string | null | undefined,
): ("text" | "vision" | "audio" | "pdf")[] {
  if (!model || !model.trim()) return ["text"];
  const entry = MODEL_SEED_PRIORS.find((item) => item.match.test(model));
  if (!entry) return ["text"];
  return [...entry.modalities];
}
