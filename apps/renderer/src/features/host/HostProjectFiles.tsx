import { useMemo } from "react";
import { FileCode2 } from "lucide-react";
import type { TranscriptItem } from "@team/contracts/product";
import { useI18n } from "../../i18n/i18n";
import { publishedEditPaths } from "../conversation/activityPresentation";

type Reference = { path: string; line?: number; changed: boolean };

function locate(text: string, name: string) {
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    if (i > 0 && /[\p{L}\p{N}._/\\-]/u.test(text[i - 1])) continue;
    const end = i + name.length;
    if (end < text.length && /[\p{L}\p{N}_/\\-]/u.test(text[end])) continue;
    if (/^\.[a-z0-9]/i.test(text.slice(end, end + 2))) continue;
    const match = /^(?::|#L)([1-9][0-9]{0,6})(?!\d)/.exec(
      text.slice(end, end + 12),
    );
    return { line: match ? Number(match[1]) : undefined };
  }
}

// Only offer paths returned by successful file tools. A free-form model
// string, terminal output or copied URL is not a workspace file reference.
export function projectReferences(text: string, items: TranscriptItem[]) {
  const refs = new Map<string, Reference>();
  function add(candidate: unknown, changed = false) {
    if (
      typeof candidate !== "string" ||
      !candidate ||
      candidate.length > 1000 ||
      /[:\\\x00-\x1f]/.test(candidate) ||
      candidate.split("/").some((p) => !p || p === "." || p === "..")
    )
      return;
    if (refs.get(candidate)?.changed) return;
    const mention = locate(text, candidate);
    if (!mention && !changed) return;
    refs.set(candidate, { path: candidate, changed, line: mention?.line });
  }
  for (const item of items) {
    if (item.kind !== "tool" || item.status !== "completed") continue;
    const name = item.toolName;
    if (name === "team_host_inline_edit") {
      for (const path of publishedEditPaths(item)) add(path, true);
      continue;
    }
    if (
      !item.output ||
      !["team_read_file", "team_read_files", "team_search_workspace"].includes(
        name ?? "",
      )
    )
      continue;
    try {
      const data = JSON.parse(item.output);
      if (name === "team_read_file" && data.exists === true) add(data.path);
      if (name === "team_read_files" && Array.isArray(data))
        for (const file of data) if (file.exists === true) add(file.path);
      if (name === "team_search_workspace" && Array.isArray(data.matches))
        for (const item of data.matches) add(item.path);
    } catch {
      /* A clipped receipt cannot supply a file target. */
    }
  }
  return [...refs.values()].sort(
    (a, b) => Number(b.changed) - Number(a.changed),
  );
}

export function HostProjectFiles({
  text,
  items,
  onOpen,
}: {
  text: string;
  items: TranscriptItem[];
  onOpen: (file: Reference) => void;
}) {
  const { t } = useI18n();
  const refs = useMemo(() => projectReferences(text, items), [text, items]);
  const link = (ref: Reference) => {
    const label = ref.path + (ref.line ? ":" + ref.line : "");
    return (
      <button
        type="button"
        key={ref.path}
        title={label}
        aria-label={t("Open project file {path}", { path: label })}
        onClick={() => onOpen(ref)}
      >
        <FileCode2 size={14} aria-hidden />
        <bdi dir="ltr">{label}</bdi>
      </button>
    );
  };
  if (!refs.length) return null;
  return (
    <div
      className="host-project-files"
      aria-label={t("Project files")}
      role="group"
    >
      {refs.slice(0, 4).map(link)}
      {refs.length > 4 && (
        <details>
          <summary>
            {t("{count} more files", { count: refs.length - 4 })}
          </summary>
          {refs.slice(4).map(link)}
        </details>
      )}
    </div>
  );
}
