import { createHash } from "node:crypto";

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function source(value: unknown) {
  const entry = object(value);
  if (!entry || typeof entry.text !== "string") return JSON.stringify(value);
  const { text, ...header } = entry;
  return JSON.stringify(header) + "\n" + text;
}

// Command output and source are already text. Wrapping them a second time in
// JSON makes regexes, literal newlines and Windows paths hard to distinguish.
export function approvedChanges(
  name: string,
  input: Record<string, unknown> | undefined,
  result: unknown,
) {
  if (
    name !== "team_host_inline_edit" ||
    object(result)?.state !== "published" ||
    !Array.isArray(input?.edits)
  )
    return;
  return input.edits.flatMap((edit) => {
    const entry = object(edit);
    if (
      !entry ||
      typeof entry.path !== "string" ||
      typeof entry.oldText !== "string" ||
      typeof entry.newText !== "string"
    )
      return [];
    const lines = (s: string, sign: string) =>
      s
        ? s
            .replaceAll("\r\n", "\n")
            .split("\n")
            .map((row) => sign + row)
        : [];
    return [
      {
        path: entry.path,
        kind: entry.expectedSha256 === null ? "New file" : "Edit file",
        diff: [
          ...lines(entry.oldText, "− "),
          ...lines(entry.newText, "+ "),
        ].join("\n"),
      },
    ];
  });
}

export class HostFeedback {
  private failure?: string;
  render(
    name: string,
    input: Record<string, unknown>,
    result: unknown,
    raw: string,
  ) {
    const value = object(result);
    if (name === "team_read_files" && Array.isArray(result))
      return result.map(source).join("\n\n");
    if (name === "team_read_file") return source(value);
    if (
      name === "team_host_inline_edit" &&
      value?.state === "published" &&
      Array.isArray(input.edits)
    ) {
      const changed = input.edits
        .map((e) => object(e))
        .map((e) => {
          if (!e || typeof e.newText !== "string") return "";
          return (
            "Applied to " +
            JSON.stringify(e.path) +
            " (literal replacement):\n" +
            e.newText
          );
        });
      return (
        JSON.stringify({
          state: value.state,
          id: value.id,
          files: value.files,
        }) +
        "\n" +
        changed.join("\n")
      );
    }
    if (
      name === "team_host_check" &&
      typeof value?.exitCode === "number" &&
      typeof value.output === "string"
    ) {
      const { output, locations, ...data } = value;
      let feedback = "";
      if (value.exitCode === 0) this.failure = undefined;
      else {
        // Ignore volatile timing and process labels, never test values or locations.
        const key = createHash("sha256")
          .update(JSON.stringify(input.argv))
          .update(
            output
              .replace(/\b\d+(?:\.\d+)?ms\b/g, "<duration>")
              .replace(/duration_ms \d+(\.\d+)?/g, "duration_ms")
              .replace(/\(node:\d+\)/g, "(node)"),
          )
          .digest("hex");
        if (this.failure === key)
          feedback =
            "\nThe same check failed the same way after the last change. Re-evaluate the cause. Look at the failing assertion, concrete inputs and exact saved bytes before proposing a different repair. Preserve the test contract.";
        this.failure = key;
      }
      const excerpts = Array.isArray(locations)
        ? locations.map((v) => source(v)).join("\n")
        : "";
      return (
        JSON.stringify(data) +
        "\n" +
        output +
        (excerpts ? "\nProject locations from diagnostics:\n" + excerpts : "") +
        feedback
      );
    }
    return raw;
  }
}
