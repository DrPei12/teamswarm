import { memo, useState } from "react";
import { Disclosure as ActivityBody } from "../../design-system/components/Disclosure";
import { QuietDots } from "../../design-system/StatusIndicators";
import {
  ChevronRight,
  FileCode2,
  Terminal,
  Wrench,
  Circle,
  Users,
  BookOpen,
  GitBranch,
} from "lucide-react";
import type { TranscriptItem } from "@team/contracts/product";
import { MessageContent } from "./MessageContent";
import { useI18n } from "../../i18n/i18n";
import {
  groupActivity,
  publishedEditPaths,
  delegationRows,
  toolValue,
  canExpandActivity,
  commandHasNonzeroExit,
  commandSummary,
  field,
  type ActivityGroup,
} from "./activityPresentation.ts";

function GroupedActivity({
  group,
  members,
}: {
  group: ActivityGroup;
  members: { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const failed = group.items.some(
    (i) => i.status === "failed" || i.status === "interrupted",
  );
  const running = group.items.some((i) => i.status === "running");
  if (group.kind === "context" && group.items.length === 1)
    return <ActivityItem item={group.items[0]} members={members} />;
  if (group.kind === "context")
    return (
      <div
        className={`activity-item activity-context ${failed ? "failed" : running ? "running" : ""}`}
      >
        <BookOpen size={15} />
        <span>{t("Read project context")}</span>
        {failed && <small>{t("Some context could not be read")}</small>}
        {group.items
          .filter((i) => i.status === "failed" || i.status === "interrupted")
          .map((i) => (
            <ActionError key={i.id} item={i} />
          ))}
        {running && <small>{t("Running…")}</small>}
      </div>
    );
  const names = [
    ...new Set(
      delegationRows(group.items, members)
        .map((row) => row.name)
        .filter(Boolean),
    ),
  ];
  return (
    <div
      className={`activity-item ${failed ? "failed" : running ? "running" : ""}`}
    >
      <div className="activity-summary-row">
        <Users size={15} />
        <span>
          {t("Create members and assign work")}
          {names.length ? ` · ${names.join("、")}` : ""}
        </span>
        {failed && <small>{t("Needs attention")}</small>}
      </div>
      {group.items.map((item) => (
        <ActionError key={item.id} item={item} />
      ))}
    </div>
  );
}

function ActionError({ item }: { item: TranscriptItem }) {
  const { t } = useI18n();
  if (item.status !== "failed" && item.status !== "interrupted") return null;
  const result = toolValue(item.output);
  return (
    <small className="session-status">
      {field(result, "error") ||
        field(result, "message") ||
        t("This action did not complete.")}
    </small>
  );
}

function ToolDetails({ item }: { item: TranscriptItem }) {
  if (item.toolName === "team_host_inline_edit" && item.changes?.length)
    return null;
  const args = toolValue(item.text);
  if ((item.toolName ?? item.title) === "team_write_file")
    return (
      <>
        <pre>{field(args, "text")}</pre>
        <ActionError item={item} />
      </>
    );
  if ((item.toolName ?? item.title) === "team_edit_file")
    return (
      <>
        <pre className="activity-diff-before">{field(args, "oldText")}</pre>
        <pre className="activity-diff-after">{field(args, "newText")}</pre>
        <ActionError item={item} />
      </>
    );
  return (
    <>
      {item.text && <pre>{item.text}</pre>}
      {item.output && <pre className="activity-output">{item.output}</pre>}
    </>
  );
}

const toolLabels: Record<string, string> = {
  team_set_member_permissions: "Manage member permissions",
  team_pending_permissions: "Check pending approvals",
  team_answer_permission: "Answer permission request",
  AskUserQuestion: "Asked the user",
  team_write_file: "Wrote file",
  team_edit_file: "Edited file",
  team_read_work: "Read work details",
  team_read_file: "Read file",
  team_review: "Request independent review",
  team_directory: "Read execution resources",
  team_directory_detail: "Read resource details",
  team_check_resource: "Check execution connection",
  team_select_resource: "Select execution resource",
  team_derive_resource: "Save model choice",
  team_project_context: "Read project context",
  team_adoption_context: "Read project context",
  team_adopt_branch: "Adopt ideas into mainline",
  team_save_insight: "Preserve an idea",
  team_state: "Read team progress",
  team_device_resources: "Read device resources",
  team_submit_result: "Submit work result",
  team_read_artifact: "Read submitted file",
  team_accept_work: "Record independent review",
  team_review_evidence: "Read verification evidence",
  team_message: "Send collaboration message",
  team_inbox: "Read member messages",
  team_delegate: "Assign work",
  team_add_member: "Create member",
  team_define_requirements: "Confirm requirements",
  team_publish_definition: "Update shared project context",
  team_context_index: "Find context",
  team_context_read: "Read context",
  team_list_files: "List files",
  team_search_workspace: "Search project",
  team_read_files: "Read project files",
  team_host_check: "Run project check",
  team_allocation_candidates: "Compare execution candidates",
  team_plan_workflow: "Plan workflow",
  team_remove_member: "Retire member",
  team_host_inline_edit: "Edit project file",
  team_read_artifacts: "Read submitted file",
  team_save_handoff_memo: "Save handoff notes",
  team_yield: "Pause work for a dependency",
  team_read_exchange: "Read member exchange",
  host_read_probe: "Inspect project files",
  host_load_tools: "Load tools",
  Read: "Read file",
  ReadFile: "Read file",
  Write: "Wrote file",
  Edit: "Edited file",
  apply_patch: "Edited file",
  Grep: "Search file contents",
  Glob: "Find files",
  ListDir: "List files",
  Bash: "Run command",
  exec_command: "Run command",
  shell_command: "Run command",
  WebSearch: "Search web",
  webSearch: "Search web",
  view_image: "View image",
  Agent: "Start agent",
  spawn_agent: "Start agent",
  send_message: "Send collaboration message",
  wait_agent: "Wait for agent",
  followup_task: "Continue work",
};
function commandLabel(command: string) {
  const parts = command.match(/"(?:[^"\\]|\\.)*"/g);
  if (parts?.join(" ") === command) {
    try {
      const args = parts.map((p) => JSON.parse(p) as string);
      return args
        .map((s, i) =>
          !i && /[\\/]node\.exe$/i.test(s)
            ? "node"
            : /^[\w./:@-]+$/.test(s)
              ? s
              : JSON.stringify(s),
        )
        .join(" ");
    } catch {
      /* Keep the original display for other command syntaxes. */
    }
  }
  const shell = command.match(
    /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?["']?\s+.*?-(?:Command|c)\s+([\s\S]*)$/i,
  );
  return (shell?.[1] ?? command).replace(/^(['"])([\s\S]*)\1$/, "$2");
}

function retiredMembersHint(
  args: unknown,
  members: { id: string; name: string }[],
  t: (key: string, values?: Record<string, string | number>) => string,
) {
  const raw =
    args && typeof args === "object"
      ? (args as Record<string, unknown>)
      : undefined;
  const ids = [
    ...new Set([
      ...(typeof raw?.memberId === "string" && raw.memberId.trim()
        ? [raw.memberId.trim()]
        : []),
      ...(Array.isArray(raw?.memberIds)
        ? raw.memberIds
            .filter((v): v is string => typeof v === "string" && !!v.trim())
            .map((v) => v.trim())
        : []),
    ]),
  ];
  if (!ids.length) return undefined;
  const names = ids
    .map((id) => members.find((m) => m.id === id)?.name)
    .filter((name): name is string => !!name);
  if (names.length === ids.length)
    return names.length <= 3
      ? names.join("、")
      : `${names.slice(0, 2).join("、")} +${names.length - 2}`;
  if (ids.length === 1) return names[0] ?? ids[0].slice(0, 8);
  return t("{count} members", { count: ids.length });
}

const ActivityItem = memo(function ActivityItem({
  item,
  members = [],
}: {
  item: TranscriptItem;
  members?: { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? false;
  const exited = item.kind === "command" && commandHasNonzeroExit(item);
  const tool = item.toolName ?? item.title ?? "";
  if (item.kind === "message")
    return (
      <MessageContent text={item.text} pending={item.status === "running"} />
    );
  const Icon =
    item.kind === "command"
      ? Terminal
      : item.kind === "file" ||
          ["team_write_file", "team_edit_file"].includes(tool)
        ? FileCode2
        : item.kind === "reasoning" || item.kind === "status"
          ? Circle
          : Wrench;
  const args = toolValue(item.text);
  const hint = [
    "team_write_file",
    "team_edit_file",
    "team_read_file",
    "Read",
    "ReadFile",
    "Write",
    "Edit",
    "view_image",
  ].includes(tool)
    ? (
        field(args, "path") ||
        field(args, "file_path") ||
        field(args, "filePath")
      )
        .split(/[\\/]/)
        .at(-1)
    : tool === "team_search_workspace"
      ? field(args, "query").slice(0, 100)
      : ["team_read_files", "team_host_inline_edit"].includes(tool)
        ? field(args, "paths").slice(0, 120)
        : ["Grep", "Glob"].includes(tool)
          ? field(args, "pattern").slice(0, 100)
          : tool === "team_read_work"
            ? field(args, "workId").slice(0, 8)
            : tool === "team_remove_member"
              ? retiredMembersHint(args, members, t)
              : ["team_add_member", "team_delegate"].includes(tool)
                ? field(args, "name") ||
                  members.find((m) => m.id === field(args, "memberId"))?.name ||
                  field(args, "memberId").slice(0, 8)
                : ["WebSearch", "webSearch"].includes(tool)
                  ? (field(args, "query") || item.text).slice(0, 100)
                  : undefined;
  const title =
    item.kind === "status"
      ? [t(item.title ?? "Working"), item.text].filter(Boolean).join(" · ")
      : (item.kind === "command"
          ? t(
              item.status === "running"
                ? "Running {command}"
                : exited
                  ? "Command exited: {command}"
                  : item.status === "completed"
                    ? "Ran {command}"
                    : "Command did not complete: {command}",
              { command: commandLabel(item.title || item.text) },
            )
          : tool
            ? [t(toolLabels[tool] ?? tool), hint].filter(Boolean).join(" ")
            : "") ||
        (item.kind === "reasoning"
          ? t(
              item.status === "running" && !item.text.trim()
                ? "Thinking…"
                : "Thinking",
            )
          : item.kind === "file"
            ? item.changes
                ?.map((c) => c.path.split(/[\\/]/).at(-1))
                .join(", ") || t("File changes")
            : t("Tool activity"));
  if (!canExpandActivity(item))
    return (
      <div className={`activity-item ${item.status}`}>
        <div className="activity-summary-row">
          <Icon size={15} />
          <span title={title}>{title}</span>
        </div>
        <ActionError item={item} />
      </div>
    );
  return (
    <div className={`activity-item ${exited ? "exited" : item.status}`}>
      <button
        className="activity-toggle"
        aria-expanded={open}
        onClick={() => setChoice(!open)}
      >
        <Icon size={15} />
        <span title={title}>{title}</span>
        <ChevronRight size={13} className={open ? "expanded" : ""} />
        {item.exitCode != null && item.exitCode !== 0 && (
          <small className={exited ? "activity-exit-code" : undefined}>
            {t("Exit code")} {item.exitCode}
          </small>
        )}
      </button>
      <ActivityBody open={open} className="activity-body">
        {item.kind === "reasoning" ? (
          <MessageContent
            text={item.text || t("Waiting for progress…")}
            pending={item.status === "running"}
          />
        ) : (
          <>
            <ToolDetails item={item} />
            {item.changes?.map((change, index) => (
              <div className="activity-change" key={`${change.path}:${index}`}>
                <span>
                  {t(change.kind)} · {change.path}
                </span>
                {change.diff && <pre>{change.diff}</pre>}
              </div>
            ))}
            {item.truncated && <small>{t("Output truncated")}</small>}
            {!item.output &&
              !item.changes?.length &&
              item.status === "running" && <span>{t("Running…")}</span>}
          </>
        )}
      </ActivityBody>
    </div>
  );
});

/** One row for a run of commands. Successful commands stay behind the count;
 * running and unsuccessful ones remain visible without expanding. */
function CommandGroup({ group }: { group: ActivityGroup }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const summary = commandSummary(group.items);
  const shown = open ? group.items : summary.visible;
  return (
    <div
      className={`activity-item activity-commands ${summary.running ? "running" : ""}`}
    >
      <button
        className="activity-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Terminal size={15} />
        <span>
          {t(
            summary.running
              ? "Running commands · {count}"
              : "Ran {count} commands",
            { count: summary.total },
          )}
        </span>
        <ChevronRight size={13} className={open ? "expanded" : ""} />
        {summary.nonzero > 0 && (
          <small className="activity-exit-code">
            {t("{count} with nonzero exit", { count: summary.nonzero })}
          </small>
        )}
        {summary.incomplete > 0 && (
          <small>
            {t("{count} did not complete", { count: summary.incomplete })}
          </small>
        )}
      </button>
      {shown.length > 0 && (
        <div className="activity-command-list">
          {shown.map((item) => (
            <ActivityItem item={item} key={item.id} />
          ))}
        </div>
      )}
    </div>
  );
}

function SubagentActivity({
  group,
  members,
}: {
  group: ActivityGroup;
  members: { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const state = group.items.find((item) => item.id === group.id);
  const thread = group.items[0].nativeThreadId!;
  const children = group.items.filter((item) => item.id !== group.id);
  const status =
    state?.status ??
    (children.some((i) => i.status === "running") ? "running" : "unknown");
  const isRunning = status === "running";
  const label = state?.text?.trim() || "";
  const shortId = thread.slice(-8);
  const latestItem = [...children].reverse().find((i) => i.title || i.text);
  const latestHint = latestItem
    ? (latestItem.title || latestItem.text || "").slice(0, 56)
    : "";
  return (
    <details
      className={`activity-subagent subagent-card status-${status}`}
      data-native-thread={thread}
      open={isRunning || undefined}
    >
      <summary
        className={`activity-summary-row subagent-card-header ${status}`}
      >
        <span
          className={`subagent-icon-badge ${isRunning ? "is-running" : ""}`}
          aria-hidden="true"
        >
          <GitBranch size={13} />
        </span>
        <span className="subagent-card-copy">
          <span className="subagent-card-title-row">
            <strong className="subagent-card-title">
              {label ? `${t("Subagent")} · ${label}` : t("Subagent")}
            </strong>
            <code className="subagent-thread-id">#{shortId}</code>
          </span>
          {(children.length > 0 || latestHint) && (
            <span className="subagent-card-meta">
              {children.length > 0 && (
                <span>
                  {children.length} {children.length === 1 ? "step" : "steps"}
                </span>
              )}
              {latestHint && (
                <span className="subagent-latest-hint">{latestHint}</span>
              )}
            </span>
          )}
        </span>
        <span className={`subagent-status-pill status-${status}`}>
          <span className="subagent-status-dot" aria-hidden="true" />
          <small>{t(status)}</small>
        </span>
        <ChevronRight
          size={13}
          className="subagent-chevron"
          aria-hidden="true"
        />
      </summary>
      <div className="activity-subagent-items subagent-timeline">
        {children.map((item) => (
          <ActivityItem item={item} members={members} key={item.id} />
        ))}
      </div>
    </details>
  );
}

type TimelineMembers = { id: string; name: string }[];

function Timeline({
  groups,
  members,
}: {
  groups: ActivityGroup[];
  members: TimelineMembers;
}) {
  return (
    <>
      {groups.map((group) =>
        group.kind === "item" ||
        (group.kind === "commands" && group.items.length === 1) ? (
          <ActivityItem
            item={group.items[0]}
            members={members}
            key={group.id}
          />
        ) : group.kind === "commands" ? (
          <CommandGroup group={group} key={group.id} />
        ) : group.kind === "subagent" ? (
          <SubagentActivity group={group} members={members} key={group.id} />
        ) : (
          <GroupedActivity group={group} members={members} key={group.id} />
        ),
      )}
    </>
  );
}

// A successful retry has one current result. Old attempts remain individually
// accessible without combining their failed checks with the current timeline.
function splitTimeline(items: TranscriptItem[]) {
  const earlier = new Map<string, TranscriptItem[]>();
  const current: TranscriptItem[] = [];
  for (const item of items) {
    const id = item.earlierAttemptId;
    if (!id) current.push(item);
    else {
      const log = earlier.get(id);
      if (log) log.push(item);
      else earlier.set(id, [item]);
    }
  }
  return { earlier, groups: groupActivity(current) };
}

function EarlierAttempt({
  log,
  members,
}: {
  log: TranscriptItem[];
  members: TimelineMembers;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [header, ...steps] = log;
  return (
    <details
      className="activity-earlier"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{t("Earlier attempt")}</summary>
      {open && (
        <div className="activity-command-list">
          <p>{t(header.output || header.status)}</p>
          <Timeline groups={groupActivity(steps)} members={members} />
        </div>
      )}
    </details>
  );
}

export const ConversationActivity = memo(function ConversationActivity({
  items,
  running = false,
  elapsedMs,
  members = [],
}: {
  items: TranscriptItem[];
  running?: boolean;
  elapsedMs?: number;
  members?: { id: string; name: string }[];
}) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? running;
  const { groups, earlier } = splitTimeline(items);
  if (!groups.length && !earlier.size) return null;
  const edited = new Set(items.flatMap(publishedEditPaths));
  const subagentGroups = groups.filter((g) => g.kind === "subagent");
  const runningSubagents = subagentGroups.filter((g) =>
    g.items.some((i) => i.status === "running"),
  ).length;
  const seconds = Math.max(1, Math.round((elapsedMs ?? 0) / 1000));
  return (
    <div className={`conversation-activity ${running ? "running" : ""}`}>
      <button
        className="activity-summary"
        aria-expanded={open}
        onClick={() => setChoice(!open)}
      >
        <span>
          {running ? (
            <QuietDots label={t("Working…")} />
          ) : elapsedMs == null ? (
            t("Work activity")
          ) : (
            t("Worked for {duration}", {
              duration:
                seconds >= 60
                  ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
                  : `${seconds}s`,
            })
          )}
        </span>
        {!running && edited.size > 0 && (
          <span className="activity-edit-summary">
            <FileCode2 size={13} aria-hidden />
            {t(edited.size === 1 ? "Changed 1 file" : "Changed {count} files", {
              count: edited.size,
            })}
          </span>
        )}
        {subagentGroups.length > 0 && (
          <span
            className={`activity-subagent-count ${runningSubagents > 0 ? "is-running" : ""}`}
          >
            <GitBranch size={11} aria-hidden="true" />
            <span>
              {subagentGroups.length} {t("Subagent")}
            </span>
          </span>
        )}
        <ChevronRight size={14} className={open ? "expanded" : ""} />
      </button>
      <ActivityBody open={open} className="activity-items">
        {Array.from(earlier, ([id, log]) => (
          <EarlierAttempt key={id} log={log} members={members} />
        ))}
        <Timeline groups={groups} members={members} />
      </ActivityBody>
    </div>
  );
});

export function modelLabel(model: string, effort?: string) {
  if (!model || model === "Default model" || model === "默认模型") return "";
  const display = model
    .replace(/^gpt-/i, "GPT-")
    .replace(
      /-(astra|sol|luna|terra|codex)(?=$|-)/gi,
      (_, part: string) =>
        ` ${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`,
    );
  return effort && effort !== "Default"
    ? `${display} · ${effort[0].toUpperCase()}${effort.slice(1)}`
    : display;
}
