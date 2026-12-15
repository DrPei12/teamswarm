import { useMemo, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ExternalLink,
  Folder,
  MessageSquare,
  Search,
  Trash2,
} from "lucide-react";
import type { Chat, Team, Workspace } from "@team/contracts/product";
import { useI18n } from "../../i18n/i18n";

type ArchiveFilter = "all" | "teams" | "chats";

function shortFolder(folder?: string): string {
  if (!folder) return "";
  const parts = folder.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.at(-1) || folder;
}

export function ArchivedSettings({
  workspace,
  busy,
  onRestoreTeam,
  onDeleteTeam,
  onRestoreChat,
  onOpenChat,
  onDeleteChat,
  onDone,
}: {
  workspace: Workspace;
  busy?: boolean;
  onRestoreTeam: (team: Team) => Promise<void> | void;
  onDeleteTeam: (team: Team) => void;
  onRestoreChat: (chat: Chat) => void;
  onOpenChat: (chat: Chat) => void;
  onDeleteChat: (chat: Chat) => void;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ArchiveFilter>("all");
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const archivedTeams = useMemo(
    () => workspace.teams.filter((item) => item.archived && !item.independent),
    [workspace.teams],
  );

  const archivedChats = useMemo(
    () =>
      workspace.chats.filter((item) => item.archived && item.kind !== "side"),
    [workspace.chats],
  );

  const teamById = useMemo(
    () => new Map(workspace.teams.map((item) => [item.id, item])),
    [workspace.teams],
  );

  const chatCountByTeam = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of workspace.chats) {
      if (c.kind === "side") continue;
      counts.set(c.teamId, (counts.get(c.teamId) ?? 0) + 1);
    }
    return counts;
  }, [workspace.chats]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredTeams = useMemo(() => {
    if (category === "chats") return [];
    if (!normalizedQuery) return archivedTeams;
    return archivedTeams.filter((item) =>
      `${item.name} ${(item as Team & { workspacePath?: string; folder?: string }).workspacePath ?? (item as Team & { folder?: string }).folder ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery),
    );
  }, [archivedTeams, category, normalizedQuery]);

  const filteredChats = useMemo(() => {
    if (category === "teams") return [];
    if (!normalizedQuery) return archivedChats;
    return archivedChats.filter((item) => {
      const parentTeam = teamById.get(item.teamId);
      return `${item.title} ${parentTeam?.name ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [archivedChats, category, normalizedQuery, teamById]);

  const totalCount = archivedTeams.length + archivedChats.length;
  const visibleCount = filteredTeams.length + filteredChats.length;

  return (
    <div className="archived-settings-pane">
      <div className="archived-settings-scroll">
        <div className="settings-section-intro">
          <div className="archived-header-row">
            <h3>{t("Archived")}</h3>
            {totalCount > 0 && (
              <span className="archived-count-pill">{totalCount}</span>
            )}
          </div>
          <p>
            {t(
              "View, restore, or permanently remove archived teams and conversations.",
            )}
          </p>
        </div>

        {totalCount > 0 && (
          <div className="archived-toolbar">
            <label className="archived-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={t("Filter archived items")}
                placeholder={t("Filter archived items…")}
              />
            </label>
            <div
              className="archived-filter-pills"
              role="tablist"
              aria-label={t("Archive category")}
            >
              {(
                [
                  ["all", t("All"), totalCount],
                  ["teams", t("Teams"), archivedTeams.length],
                  ["chats", t("Conversations"), archivedChats.length],
                ] as const
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={category === id}
                  className={category === id ? "is-active" : ""}
                  onClick={() => setCategory(id)}
                >
                  <span>{label}</span>
                  <span className="archived-tab-count">{count}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {totalCount === 0 ? (
          <div className="archived-empty-card">
            <div className="archived-empty-icon" aria-hidden="true">
              <Archive size={20} />
            </div>
            <strong>{t("Nothing archived yet")}</strong>
            <p>
              {t(
                "Archived teams and conversations are kept out of your sidebar and appear here whenever you want to restore them.",
              )}
            </p>
          </div>
        ) : visibleCount === 0 ? (
          <div className="archived-empty-card compact">
            <strong>{t("No matching archived items")}</strong>
            <p>{t("Try a different search term or switch category.")}</p>
          </div>
        ) : (
          <div className="archived-groups">
            {filteredTeams.length > 0 && (
              <section className="archived-section">
                <div className="archived-section-label">
                  <span>{t("Archived teams")}</span>
                  <span>{filteredTeams.length}</span>
                </div>
                <div className="settings-group-card">
                  {filteredTeams.map((item) => {
                    const count = chatCountByTeam.get(item.id) ?? 0;
                    const folderLabel = shortFolder(
                      (
                        item as Team & {
                          workspacePath?: string;
                          folder?: string;
                        }
                      ).workspacePath ??
                        (item as Team & { folder?: string }).folder,
                    );
                    const isRestoring = restoringId === item.id;
                    return (
                      <div className="archived-row" key={item.id}>
                        <span
                          className="archived-row-badge team"
                          style={
                            {
                              "--archive-dot": item.color,
                            } as React.CSSProperties
                          }
                          aria-hidden="true"
                        >
                          <Archive size={14} />
                        </span>
                        <div className="archived-row-meta">
                          <strong>{item.name}</strong>
                          <small>
                            <span>{t("{count} conversations", { count })}</span>
                            {folderLabel && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span
                                  className="archived-folder-tag"
                                  title={
                                    (
                                      item as Team & {
                                        workspacePath?: string;
                                        folder?: string;
                                      }
                                    ).workspacePath ??
                                    (item as Team & { folder?: string }).folder
                                  }
                                >
                                  <Folder size={11} aria-hidden="true" />
                                  {folderLabel}
                                </span>
                              </>
                            )}
                          </small>
                        </div>
                        <div className="archived-row-actions">
                          <button
                            type="button"
                            className="secondary-button archived-action-btn"
                            disabled={busy || isRestoring}
                            onClick={async () => {
                              setRestoringId(item.id);
                              try {
                                await onRestoreTeam(item);
                              } finally {
                                setRestoringId(null);
                              }
                            }}
                          >
                            <ArchiveRestore size={14} aria-hidden="true" />
                            <span>{t("Restore team")}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-button archived-delete-btn"
                            aria-label={t("Delete team")}
                            title={t("Delete team")}
                            disabled={busy || isRestoring}
                            onClick={() => onDeleteTeam(item)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {filteredChats.length > 0 && (
              <section className="archived-section">
                <div className="archived-section-label">
                  <span>{t("Archived conversations")}</span>
                  <span>{filteredChats.length}</span>
                </div>
                <div className="settings-group-card">
                  {filteredChats.map((item) => {
                    const parentTeam = teamById.get(item.teamId);
                    const teamArchived = Boolean(parentTeam?.archived);
                    const msgCount = item.messages?.length ?? 0;
                    return (
                      <div className="archived-row" key={item.id}>
                        <span
                          className="archived-row-badge chat"
                          aria-hidden="true"
                        >
                          <MessageSquare size={14} />
                        </span>
                        <div className="archived-row-meta">
                          <strong>{item.title}</strong>
                          <small>
                            <span>
                              {parentTeam?.independent
                                ? t("Independent chats")
                                : parentTeam?.name || t("Team")}
                            </span>
                            {teamArchived && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{t("Archived")}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>
                              {t("{count} messages", { count: msgCount })}
                            </span>
                          </small>
                        </div>
                        <div className="archived-row-actions">
                          <button
                            type="button"
                            className="secondary-button archived-action-btn"
                            disabled={busy}
                            onClick={() => onRestoreChat(item)}
                          >
                            <ArchiveRestore size={14} aria-hidden="true" />
                            <span>{t("Restore chat")}</span>
                          </button>
                          {!teamArchived && (
                            <button
                              type="button"
                              className="icon-button archived-open-btn"
                              aria-label={t("Restore and open")}
                              title={t("Restore and open")}
                              disabled={busy}
                              onClick={() => onOpenChat(item)}
                            >
                              <ExternalLink size={14} aria-hidden="true" />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-button archived-delete-btn"
                            aria-label={t("Delete chat")}
                            title={t("Delete chat")}
                            disabled={busy}
                            onClick={() => onDeleteChat(item)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      <div className="form-footer archived-settings-footer">
        <button type="button" className="secondary-button" onClick={onDone}>
          {t("Done")}
        </button>
      </div>
    </div>
  );
}
