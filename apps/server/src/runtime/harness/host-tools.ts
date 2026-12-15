import { isDeepStrictEqual } from "node:util";
import { conflict } from "../../api/errors.js";
import type { Tool } from "@earendil-works/pi-ai";
import type { ToolSpec } from "@team/contracts/runtime";
import { estimateTokens } from "../context/context-budget.js";
import { resourcePlanningGuidance } from "../scheduling/resource-planning.js";

// The engine has already checked role, branch, configuration and mount permissions.
// This index controls disclosure only. It cannot introduce a new Team capability.
export const hostToolContract = "native-progressive-3";
export const discoveryName = "host_load_tools";
const groups = {
  assign: [
    "team_delegate",
    "team_plan_workflow",
    "team_continue_work",
    "team_replace_work",
  ],
  members: [
    "team_add_member",
    "team_remove_member",
    "team_set_member_permissions",
    "team_pending_permissions",
    "team_answer_permission",
  ],
  resources: [
    "team_allocation_candidates",
    "team_device_resources",
    "team_directory",
    "team_directory_detail",
    "team_check_resource",
    "team_select_resource",
    "team_derive_resource",
  ],
  review: [
    "team_read_work",
    "team_review",
    "team_set_acceptance_evidence",
    "team_read_artifacts",
    "team_read_artifact",
  ],
  messages: [
    "team_message",
    "team_inbox",
    "team_read_exchange",
    "team_send",
    "team_reply",
    "team_resolve",
  ],
  project: [
    "team_project_context",
    "team_acknowledge_context",
    "team_publish_definition",
    "team_adoption_context",
    "team_adopt_branch",
  ],
  memory: [
    "team_host_note",
    "team_save_insight",
    "team_insight_sources",
    "team_memory_list",
    "team_memory_change",
    "team_save_handoff_memo",
  ],
  skills: ["team_skill_list", "team_skill_read"],
  mcp: ["team_mcp_list", "team_mcp_schema", "team_mcp_call"],
  preview: [
    "team_preview_prepare",
    "team_preview_status",
    "team_preview_handoff",
  ],
};

const groupByTool = new Map<string, string>(
  Object.entries(groups).flatMap(([group, names]) =>
    names.map((name) => [name, group] as const),
  ),
);
const coordination = new Set([
  "team_read_work",
  "team_review",
  "team_read_artifacts",
  "team_continue_work",
  "team_inbox",
]);
const probe: Tool = {
  name: "host_read_probe",
  description:
    "Investigate multiple project files in a separate read-only context. Returns a finding with file hashes and line ranges.",
  parameters: {
    type: "object",
    properties: { question: { type: "string", minLength: 1, maxLength: 2000 } },
    required: ["question"],
    additionalProperties: false,
  } as unknown as Tool["parameters"],
};

export type Disclosure = { group: string; tools: Tool[] };

export function nativeToolPlan(
  specs: readonly ToolSpec[],
  mode?: "dialogue" | "coordination",
  solo = false,
) {
  const eligible: Tool[] = specs
    .filter((t) => t.name !== probe.name && t.name !== discoveryName)
    .map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.inputSchema as Tool["parameters"],
    }));
  const names = new Set(eligible.map((t) => t.name));
  if (!solo && names.has("team_read_file") && names.has("team_list_files"))
    eligible.push(probe);
  const initial: Tool[] = [];
  const deferred = new Map<string, Tool[]>();
  for (const tool of eligible) {
    const group = groupByTool.get(tool.name);
    if (!group || (mode === "coordination" && coordination.has(tool.name))) {
      initial.push(tool);
      continue;
    }
    if (!deferred.has(group)) deferred.set(group, []);
    deferred.get(group)!.push(tool);
  }
  if (deferred.size) {
    const entries = [...deferred]
      .map(
        ([group, tools]) =>
          group +
          ": " +
          tools.map((t) => t.name.slice("team_".length)).join(", "),
      )
      .join(". ");
    const discover: Tool = {
      name: discoveryName,
      description:
        "Load a group of Team tools for the next request. Only loads schemas, never executes them. Available groups (names omit team_): " +
        entries +
        ".",
      parameters: {
        type: "object",
        properties: { group: { type: "string", enum: [...deferred.keys()] } },
        required: ["group"],
        additionalProperties: false,
      } as unknown as Tool["parameters"],
    };
    // Small or custom tool contracts cost less to show directly.
    if (
      !initial.length ||
      estimateTokens([discover, ...initial]) >= estimateTokens(eligible)
    ) {
      initial.splice(0, initial.length, ...eligible);
      deferred.clear();
    } else initial.push(discover);
  }
  const lookup = (key: string) => {
    const group = deferred.has(key) ? key : groupByTool.get(key);
    const tools = group && deferred.get(group);
    if (
      !group ||
      !tools ||
      (key !== group && !tools.some((t) => t.name === key))
    )
      return;
    return { group, tools };
  };
  return { initial, eligible, lookup, groups: [...deferred.keys()] };
}

/** The model supplies the contract. Bind its concurrency token to the
 * snapshot it actually saw, never to a fresh read at mutation time. The
 * store rechecks that token inside the publication transaction. */
export function scopeOutcomeRevision(
  initial: Tool[],
  previous?: string | null,
) {
  let bound = false;
  const offered = initial.map((tool) => {
    if (tool.name !== "team_define_requirements" || previous === undefined)
      return tool;
    const copy = structuredClone(tool);
    const schema = copy.parameters as {
      properties?: {
        outcome?: { properties?: Record<string, unknown>; required?: string[] };
      };
    };
    const outcome = schema.properties?.outcome;
    if (
      !outcome?.properties?.expectedRequirementId ||
      !outcome.properties.specification
    )
      return tool;
    delete outcome.properties.expectedRequirementId;
    outcome.required = outcome.required?.filter(
      (key) => key !== "expectedRequirementId",
    );
    copy.description =
      "Host only. Establish requirements once before delegation. Supply content and affectedWorkIds ([] for new work, never the Host work ID). Include outcome.specification only when defining or revising the result contract. The service checks the branch version.";
    bound = true;
    return copy;
  });
  function bind(name: string, args: Record<string, unknown>) {
    const outcome = args.outcome;
    if (
      !bound ||
      name !== "team_define_requirements" ||
      !outcome ||
      typeof outcome !== "object" ||
      Array.isArray(outcome)
    )
      return args;
    if (
      "expectedRequirementId" in outcome &&
      outcome.expectedRequirementId !== previous
    )
      throw conflict(
        "outcome_changed",
        "The outcome revision differs from this branch snapshot. Supply only outcome.specification.",
      );
    return {
      ...args,
      outcome: { ...outcome, expectedRequirementId: previous },
    };
  }
  return { offered, bind };
}

/** Recover only unambiguous protocol envelopes after an actual tool error.
 * A JSON answer to a normal user question remains ordinary content. Text is
 * never converted into an executable invocation. */
export function isToolEnvelope(
  text: string,
  offered: readonly Tool[],
): boolean {
  try {
    const value = JSON.parse(text);
    return (
      !!value &&
      typeof value === "object" &&
      Object.keys(value).length === 2 &&
      offered.some((t) => t.name === value.name) &&
      typeof value.arguments === "object" &&
      value.arguments !== null &&
      !Array.isArray(value.arguments)
    );
  } catch {
    return false;
  }
}

type Rejection = {
  name: string;
  args: Record<string, unknown>;
  code: string;
  message: string;
};

/** Only deterministic rejections are remembered. A fresh observation or
 * successful operation invalidates the previous input immediately. */
export class ToolRejections {
  private last?: Rejection;
  private count = 0;

  clear() {
    this.last = undefined;
    this.count = 0;
  }

  repeated(name: string, args: Record<string, unknown>) {
    if (this.last?.name === name && isDeepStrictEqual(args, this.last.args))
      return this.last;
  }

  record(failure: Rejection) {
    const prior = this.last;
    this.count =
      prior?.name === failure.name &&
      prior.code === failure.code &&
      prior.message === failure.message
        ? this.count + 1
        : 1;
    this.last = failure;
    return this.count;
  }
}

export function disclosureReceipt({ group, tools }: Disclosure) {
  return {
    group,
    availableNext: tools.map((t) => t.name),
    executed: false,
    ...(group === "resources" ? { guidance: resourcePlanningGuidance } : {}),
  };
}
