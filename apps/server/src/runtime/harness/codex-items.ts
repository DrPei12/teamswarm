import type { TranscriptItem } from "@team/contracts/product";

/** Only public display items are projected; internal reasoning content is never inspected. */
export function codexDisplayItem(
  item: Record<string, any>,
  completed: boolean,
): TranscriptItem | null {
  const status =
    ["failed", "declined"].includes(item.status) || item.success === false
      ? "failed"
      : completed
        ? "completed"
        : "running";
  const base = { id: String(item.id), status } as const;
  if (item.type === "agentMessage")
    return {
      ...base,
      kind: "message",
      text: item.text ?? "",
      phase: item.phase,
    };
  if (item.type === "reasoning") {
    const text = (Array.isArray(item.summary) ? item.summary : [])
      .map((part: any) => typeof part === "string" ? part : (part?.text ?? ""))
      .join("\n\n").trim();
    // A terminal item with no summary also clears any running row with this ID.
    return { ...base, kind: "reasoning", text };
  }
  if (item.type === "commandExecution")
    return {
      ...base,
      kind: "command",
      text: item.command ?? "",
      title: item.command ?? "",
      output: String(item.aggregatedOutput ?? "").slice(0, 65536),
      truncated: String(item.aggregatedOutput ?? "").length > 65536,
      exitCode: item.exitCode,
    };
  if (item.type === "fileChange")
    return {
      ...base,
      kind: "file",
      text: "",
      changes: (item.changes ?? []).map((c: any) => ({
        path: String(c.path ?? ""),
        kind: typeof c.kind === "string" ? c.kind : (c.kind?.type ?? "update"),
        diff: typeof c.diff === "string" ? c.diff.slice(0, 65536) : undefined,
      })),
    };
  if (["dynamicToolCall", "mcpToolCall", "webSearch"].includes(item.type)) {
    const output =
      item.contentItems ?? item.result ?? item.error ?? item.action ?? null;
    const serialized = output == null ? "" : JSON.stringify(output, null, 2);
    const name = item.type === "webSearch" ? "webSearch" : [item.tool, item.name, item.callName]
      .find(value => typeof value === "string" && value.trim());
    const emptyDiscovery = /^(list_mcp_resources|list_mcp_resource_templates)$/.test(name ?? "") &&
      status === "completed" && [output?.resources, output?.resourceTemplates].some(value => Array.isArray(value) && !value.length);
    const query = item.type === "webSearch" ? item.query ?? item.action?.query : undefined;
    return {
      ...base,
      kind: "tool",
      ...(name ? { toolName: name } : {}),
      title: [item.server, name ?? "Tool"].filter(Boolean).join(" / "),
      text: typeof query === "string" ? query.slice(0, 2000) :
        item.arguments == null ? "" : JSON.stringify(item.arguments, null, 2),
      ...(emptyDiscovery ? { activityHidden: true } : {}),
      output: serialized.slice(0, 65536),
      truncated: serialized.length > 65536,
    };
  }
  return null;
}
