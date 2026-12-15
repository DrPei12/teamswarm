import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  MessageCircle,
  Sparkles,
  Users,
} from "lucide-react";
import type { Chat, Delivery, Team, Workspace } from "@team/contracts/product";
import { useI18n } from "../../i18n/i18n";
import { loadSideChats, sideChatKey } from "../conversation/sideChatStorage";
import {
  useTeamSubagents,
  type MemberSubagentGroup,
  type SubagentSummary,
} from "../collaboration/subagents";

const GLYPH_TONES = [
  "#f59e0b",
  "#10b981",
  "#14b8a6",
  "#84cc16",
  "#6366f1",
  "#ec4899",
];

export function SubagentGlyph({
  toneIndex,
  size = 15,
}: {
  toneIndex: number;
  size?: number;
}) {
  const color = GLYPH_TONES[toneIndex % GLYPH_TONES.length];
  const variant = toneIndex % 4;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="subagent-glyph"
      aria-hidden="true"
    >
      {variant === 0 && (
        <path
          d="M8 1.4L9.7 5.1L13.7 4.4L11.2 7.6L13.7 10.8L9.7 10.1L8 13.8L6.3 10.1L2.3 10.8L4.8 7.6L2.3 4.4L6.3 5.1L8 1.4Z"
          fill={color}
          fillOpacity="0.22"
          stroke={color}
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      )}
      {variant === 1 && (
        <>
          <circle
            cx="8"
            cy="8"
            r="5.8"
            fill={color}
            fillOpacity="0.2"
            stroke={color}
            strokeWidth="1.25"
          />
          <circle cx="8" cy="8.7" r="2.6" stroke={color} strokeWidth="1.15" />
        </>
      )}
      {variant === 2 && (
        <path
          d="M8 2.2L13.4 11.8H2.6L8 2.2Z"
          fill={color}
          fillOpacity="0.22"
          stroke={color}
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      )}
      {variant === 3 && (
        <path
          d="M8 2L12.2 3.8L14 8L12.2 12.2L8 14L3.8 12.2L2 8L3.8 3.8L8 2Z"
          fill={color}
          fillOpacity="0.22"
          stroke={color}
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export function SubagentGlyphStack({ items }: { items: SubagentSummary[] }) {
  const preview = items.slice(0, 4);
  return (
    <span className="subagent-glyph-stack" aria-hidden="true">
      {preview.map((item) => (
        <SubagentGlyph key={item.id} toneIndex={item.toneIndex} size={15} />
      ))}
    </span>
  );
}

function SubagentRow({ item }: { item: SubagentSummary }) {
  const { t } = useI18n();
  return (
    <div
      className={`overview-subagent-row status-${item.status}`}
      title={item.latestHint || item.title}
    >
      <SubagentGlyph toneIndex={item.toneIndex} size={14} />
      <span className="overview-subagent-copy">
        <span className="overview-subagent-title">{item.title}</span>
        {item.latestHint && (
          <small className="overview-subagent-hint">{item.latestHint}</small>
        )}
      </span>
      <span className={`overview-status-badge status-${item.status}`}>
        {!item.isFinished && <span className="overview-live-dot" />}
        {t(item.isFinished ? "Completed" : "Running")}
      </span>
    </div>
  );
}

function MemberSubagentSection({ group }: { group: MemberSubagentGroup }) {
  const { t } = useI18n();
  // Member subagents are ALWAYS collapsed by default (whether running or finished)
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="overview-member-group">
      <button
        type="button"
        className="overview-collapse-row"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? (
          <ChevronDown size={13} aria-hidden="true" />
        ) : (
          <ChevronRight size={13} aria-hidden="true" />
        )}
        <Users size={12} className="overview-owner-icon" aria-hidden="true" />
        <span className="overview-owner-name">{group.memberName}</span>
        <SubagentGlyphStack items={group.items} />
        <span className="overview-count-meta">
          {group.runningCount > 0 && (
            <span className="overview-running-count">
              {group.runningCount} {t("Running")}
            </span>
          )}
          {group.finishedCount > 0 && (
            <span>
              {group.runningCount > 0 ? " · " : ""}
              {group.finishedCount} {t("Completed")}
            </span>
          )}
        </span>
      </button>
      {expanded && (
        <div className="overview-subagent-list nested">
          {group.items.map((item) => (
            <SubagentRow key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  );
}

export function HostWorkspaceOverview({
  workspace,
  team,
  chat,
  folderName,
  deliveries,
  onOpenFiles,
  onOpenSideChat,
  onOpenCollaboration: _onOpenCollaboration,
}: {
  workspace: Workspace;
  team: Team;
  chat?: Chat | null;
  folderName?: string;
  deliveries: Delivery[];
  onOpenFiles: () => void;
  onOpenSideChat: () => void;
  onOpenCollaboration: () => void;
}) {
  const { t } = useI18n();
  const { hostSubagents, memberGroups, changes } = useTeamSubagents(
    workspace,
    team.id,
    chat,
  );

  // Host subagents: unfinished expanded by default, finished collapsed by default
  const hostActive = useMemo(
    () => hostSubagents.filter((s) => !s.isFinished),
    [hostSubagents],
  );
  const hostFinished = useMemo(
    () => hostSubagents.filter((s) => s.isFinished),
    [hostSubagents],
  );
  const [hostActiveOpen, setHostActiveOpen] = useState(true);
  const [hostFinishedOpen, setHostFinishedOpen] = useState(false);

  const sideChatSummary = useMemo(() => {
    if (!chat) return null;
    const saved = loadSideChats(sideChatKey(team.id, chat.id));
    if (!saved.tabs.length) return null;
    const active =
      saved.tabs.find((tab) => tab.id === saved.active) ?? saved.tabs[0];
    const latestTitle =
      active.answers.at(-1)?.question ||
      active.draft.trim() ||
      t("Side chat #{n}", { n: active.number });
    return { count: saved.tabs.length, title: latestTitle };
  }, [chat, team.id, t]);

  const changesSummary = useMemo(() => {
    const base =
      changes?.isGitRepo && changes.branch
        ? changes.branch
        : folderName || team.name;
    if (changes?.inspection === "unavailable")
      return t("Git status unavailable");
    if (changes?.isGitRepo) {
      if (changes.dirtyCount > 0) {
        const diffPart =
          changes.inspection === "partial"
            ? " · " + t("Line counts unavailable")
            : changes.additions || changes.deletions
              ? ` (+${changes.additions} -${changes.deletions})`
              : "";
        return `${base} · ${changes.dirtyCount} ${t("files")}${diffPart}`;
      }
      return `${base} · ${t("Clean")}`;
    }
    const artifactCount = deliveries.reduce(
      (sum, d) => sum + (d.files?.length ?? 0) + (d.artifactIds?.length ?? 0),
      0,
    );
    if (artifactCount > 0) {
      return `${base} · ${artifactCount} ${t("files")}`;
    }
    if (deliveries.length > 0) {
      return `${base} · ${deliveries.length} ${t("updates")}`;
    }
    return base;
  }, [changes, folderName, team.name, deliveries, t]);

  const totalSubagents =
    hostSubagents.length +
    memberGroups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <aside
      className="host-overview-card"
      aria-label={t("Workspace overview")}
      data-testid="host-workspace-overview"
    >
      {!team.independent && (
        <section className="overview-section">
          <div className="overview-section-label">{t("Changes")}</div>
          <button
            type="button"
            className="overview-entry-row"
            onClick={onOpenFiles}
            title={changesSummary}
          >
            <GitBranch size={14} aria-hidden="true" />
            <span className="overview-entry-text">{changesSummary}</span>
          </button>
        </section>
      )}

      <section className="overview-section">
        <div className="overview-section-label">{t("Side chat")}</div>
        <button
          type="button"
          className="overview-entry-row"
          onClick={onOpenSideChat}
        >
          <MessageCircle size={14} aria-hidden="true" />
          <span className="overview-entry-text">
            {sideChatSummary ? sideChatSummary.title : t("Open side chat")}
          </span>
          {sideChatSummary && sideChatSummary.count > 1 && (
            <span className="overview-pill-count">{sideChatSummary.count}</span>
          )}
        </button>
      </section>

      <section className="overview-section">
        <div className="overview-section-label">{t("Subagents")}</div>

        {totalSubagents === 0 ? (
          <div className="overview-empty-hint">
            <Sparkles size={13} aria-hidden="true" />
            <span>{t("No subagents yet")}</span>
          </div>
        ) : (
          <div className="overview-subagents-tree">
            {/* Tier 1: Host Subagents */}
            {hostSubagents.length > 0 && (
              <div className="overview-owner-block">
                {memberGroups.length > 0 && (
                  <div className="overview-tier-label">Host</div>
                )}

                {/* Host unfinished: EXPANDED by default */}
                {hostActive.length > 0 && (
                  <div className="overview-host-active">
                    <button
                      type="button"
                      className="overview-collapse-row is-active-group"
                      aria-expanded={hostActiveOpen}
                      onClick={() => setHostActiveOpen((v) => !v)}
                    >
                      {hostActiveOpen ? (
                        <ChevronDown size={13} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={13} aria-hidden="true" />
                      )}
                      <SubagentGlyphStack items={hostActive} />
                      <span className="overview-running-count">
                        {hostActive.length} {t("Running")}
                      </span>
                    </button>
                    {hostActiveOpen && (
                      <div className="overview-subagent-list">
                        {hostActive.map((item) => (
                          <SubagentRow key={item.id} item={item} />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Host finished: COLLAPSED by default */}
                {hostFinished.length > 0 && (
                  <div className="overview-host-finished">
                    <button
                      type="button"
                      className="overview-collapse-row"
                      aria-expanded={hostFinishedOpen}
                      onClick={() => setHostFinishedOpen((v) => !v)}
                    >
                      {hostFinishedOpen ? (
                        <ChevronDown size={13} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={13} aria-hidden="true" />
                      )}
                      <SubagentGlyphStack items={hostFinished} />
                      <span className="overview-count-meta">
                        {hostFinished.length} {t("Completed")}
                      </span>
                    </button>
                    {hostFinishedOpen && (
                      <div className="overview-subagent-list">
                        {hostFinished.map((item) => (
                          <SubagentRow key={item.id} item={item} />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tier 2: Member Subagents (grouped by member owner, ALWAYS collapsed by default) */}
            {memberGroups.length > 0 && (
              <div className="overview-owner-block overview-members-tier">
                <div className="overview-tier-label">{t("Members")}</div>
                {memberGroups.map((group) => (
                  <MemberSubagentSection key={group.memberId} group={group} />
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </aside>
  );
}
