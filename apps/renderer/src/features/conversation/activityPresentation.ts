import type { TranscriptItem } from "@team/contracts/product";

type RecordValue = Record<string, unknown>;
export type ActivityGroup = {
  id: string;
  kind: "context" | "delegation" | "commands" | "subagent" | "item";
  items: TranscriptItem[];
};
const contextTools = new Set([
  "team_state",
  "team_read_file",
  "team_read_work",
  "team_list_files",
  "team_directory",
  "team_directory_detail",
  "team_check_resource",
  "Read",
  "ReadFile",
  "Grep",
  "Glob",
  "ListDir",
  "team_device_resources",
  "team_project_context",
  "team_acknowledge_context",
  "team_adoption_context",
  "team_inbox",
  "team_read_artifact",
  "team_review_evidence",
  "team_native_evidence",
]);
const delegationTools = new Set(["team_add_member", "team_delegate"]);

export function toolValue(text?: string): RecordValue {
  try {
    let value: unknown = JSON.parse(text || "{}");
    for (let depth = 0; depth < 4; depth++) {
      if (Array.isArray(value))
        value =
          value.find((v) => v && typeof v === "object" && "text" in v) ??
          value[0];
      else if (
        value &&
        typeof value === "object" &&
        "type" in value &&
        "text" in value &&
        typeof value.text === "string"
      ) {
        const body = value.text;
        try {
          value = JSON.parse(body);
        } catch {
          return { message: body };
        }
      } else break;
    }
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as RecordValue)
      : {};
  } catch {
    return {};
  }
}
export const field = (object: RecordValue, key: string) =>
  typeof object[key] === "string" ? (object[key] as string) : "";

// Older Host receipts predate the display diff. The published paths on the
// receipt are still authoritative for both the count and the file links.
export function publishedEditPaths(item: TranscriptItem): string[] {
  if (
    item.kind !== "tool" ||
    item.status !== "completed" ||
    item.toolName !== "team_host_inline_edit"
  )
    return [];
  const data = toolValue(item.output);
  if (data.state && data.state !== "published") return [];
  const changes =
    data.state === "published" && Array.isArray(data.files)
      ? data.files
      : (item.changes ?? []);
  return changes.flatMap((file) =>
    typeof file?.path === "string" && file.path ? [file.path] : [],
  );
}

export function canExpandActivity(item: TranscriptItem) {
  return (
    item.kind === "command" ||
    item.kind === "file" ||
    !!item.changes?.length ||
    [
      "team_write_file",
      "team_edit_file",
      "apply_patch",
      "exec_command",
      "Bash",
      "bash",
      "shell_command",
    ].includes(item.toolName ?? item.title ?? "")
  );
}

export function groupActivity(items: TranscriptItem[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  const subagents = new Map<string, ActivityGroup>();
  let context: ActivityGroup | undefined;
  let delegation: ActivityGroup | undefined;
  // Consecutive commands share one collapsible row. Context reads and member
  // assignments already merge into their own rows, so they do not split a run.
  let commands: ActivityGroup | undefined;
  let thinking = false;
  for (const item of items) {
    if (item.activityHidden && item.status !== "failed") continue;
    if (item.kind === "reasoning" && !item.text.trim()) {
      if (item.status !== "running" || thinking) continue;
      thinking = true;
    } else thinking = false;
    if (item.nativeThreadId) {
      let group = subagents.get(item.nativeThreadId);
      if (!group) {
        group = {
          id: `subagent:${item.nativeThreadId}`,
          kind: "subagent",
          items: [],
        };
        subagents.set(item.nativeThreadId, group);
        groups.push(group);
      }
      group.items.push(item);
      continue;
    }
    // Older transcripts emitted this placeholder on every turn, including resumes.
    if (
      item.kind === "status" &&
      item.id.endsWith(":startup") &&
      (item.title === "Starting Harness" || item.title === "Harness started") &&
      (item.status === "running" || item.status === "completed")
    )
      continue;
    if (
      item.kind === "tool" &&
      contextTools.has(item.toolName ?? item.title ?? "")
    ) {
      if (!context) {
        context = { id: item.id, kind: "context", items: [] };
        groups.push(context);
      }
      context.items.push(item);
    } else if (
      item.kind === "tool" &&
      delegationTools.has(item.toolName ?? item.title ?? "")
    ) {
      if (!delegation) {
        delegation = { id: item.id, kind: "delegation", items: [] };
        groups.push(delegation);
      }
      delegation.items.push(item);
    } else if (item.kind === "command") {
      if (!commands) {
        commands = { id: item.id, kind: "commands", items: [] };
        groups.push(commands);
      }
      commands.items.push(item);
    } else {
      commands = undefined;
      groups.push({ id: item.id, kind: "item", items: [item] });
    }
  }
  return groups;
}

export function delegationRows(
  items: TranscriptItem[],
  members: { id: string; name: string }[],
) {
  const rows: {
    id: string;
    name: string;
    responsibility: string;
    created?: TranscriptItem;
    assignments: TranscriptItem[];
  }[] = [];
  const names = new Map(members.map((m) => [m.id, m.name]));
  for (const item of items.filter(
    (i) => (i.toolName ?? i.title) === "team_add_member",
  )) {
    const args = toolValue(item.text),
      result = toolValue(item.output);
    const id = field(result, "id") || item.id;
    const name = field(args, "name") || field(result, "name");
    if (name && item.status === "completed") names.set(id, name);
    rows.push({
      id,
      name,
      responsibility: field(args, "responsibility"),
      created: item,
      assignments: [],
    });
  }
  for (const item of items.filter(
    (i) => (i.toolName ?? i.title) === "team_delegate",
  )) {
    const args = toolValue(item.text),
      id = field(args, "memberId");
    let row = rows.find(
      (row) => row.id === id && row.created?.status === "completed",
    );
    if (!row) {
      row = {
        id: item.id,
        name: names.get(id) || "",
        responsibility: "",
        assignments: [],
      };
      rows.push(row);
    }
    row.assignments.push(item);
  }
  return rows;
}

export function commandHasNonzeroExit(item: TranscriptItem) {
  return (
    item.status !== "running" &&
    item.status !== "interrupted" &&
    item.exitCode != null &&
    item.exitCode !== 0
  );
}

/** Keep running commands, interruptions, and nonzero exits visible. */
export function commandSummary(items: TranscriptItem[]) {
  const nonzero = items.filter(commandHasNonzeroExit).length;
  const didNotComplete = (item: TranscriptItem) =>
    !commandHasNonzeroExit(item) &&
    (item.status === "failed" || item.status === "interrupted");
  return {
    total: items.length,
    nonzero,
    incomplete: items.filter(didNotComplete).length,
    running: items.some((i) => i.status === "running"),
    visible: items.filter(
      (item) =>
        item.status === "running" ||
        commandHasNonzeroExit(item) ||
        didNotComplete(item),
    ),
  };
}
