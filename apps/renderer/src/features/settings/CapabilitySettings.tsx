import { ResourceReleaseSetting } from "../services/RunningServices";
import { FieldSelect } from "../../design-system/components/FieldSelect";
import { Switch } from "../../design-system/Switch";
import { SegmentedControl } from "../../design-system/SegmentedControl";
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  KeyRound,
  Layers,
  LoaderCircle,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import type {
  ConnectionProtocol,
  EffectiveModelProfile,
  EffectiveWorkbenchProfile,
  ModelAccess,
  ModelUserProfile,
  TeamCapabilities,
} from "@team/contracts/allocation";
import type { Workspace } from "../../state/store";
import { api, product } from "../../services/service";
import { Modal } from "../../shared/ui";
import { useI18n } from "../../i18n/i18n";
import { Disclosure } from "../../design-system/components/Disclosure";
import { HarnessInstallation } from "../models/HarnessInstallation";
import { HarnessAccount } from "../models/HarnessAccount";
import { ChatGPTConnection } from "../models/ChatGPTConnection";
import { SubscriptionModelList } from "../models/SubscriptionModelList";
import {
  connectionSource,
  subscriptionCatalogId,
} from "../models/modelCatalog";
import { useSubscriptionCatalog } from "../models/useSubscriptionCatalog";
import { ModelPicker, modelProvider } from "../models/ModelPicker";
import {
  useHarnessCatalog,
  type HarnessInspection,
} from "../models/harnessCatalog.ts";
import { GlobalSkillSettings } from "./GlobalSkillSettings";
import { McpSettings } from "./McpSettings";
import "./capabilities.css";

const protocols: ConnectionProtocol[] = [
  "chat-completions",
  "responses",
  "anthropic-messages",
];
const protocolNames = {
  "chat-completions": "Chat Completions",
  responses: "Responses",
  "anthropic-messages": "Anthropic Messages",
};
type Installation = { installed: boolean; version: string | null };
export const capabilityTabs = [
  ["harnesses", "Harness"],
  ["connections", "Models and connections"],
  ["mcp", "MCP tools"],
  ["skills", "Text skills"],
  ["preferences", "Team preferences"],
] as const;
type Tab = (typeof capabilityTabs)[number][0];

function connectionSourceIdentity(c: ModelAccess): string {
  if (c.chatgptAccountId) return `chatgpt:${c.chatgptAccountId}`;
  if (c.kind === "subscription") return `native:${c.subscriptionHarness ?? ""}`;
  return JSON.stringify(
    Object.entries(c.endpoints)
      .filter(([, url]) => url.trim())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([protocol, url]) => [protocol, url.trim().replace(/\/+$/, "")]),
  );
}

const stripConnectionProfiles = (
  profiles: Record<string, ModelUserProfile> | undefined,
  connectionId: string,
) =>
  Object.fromEntries(
    Object.entries(profiles ?? {}).filter(
      ([key]) => !key.startsWith(`${connectionId}::`),
    ),
  );

export function CapabilitySettings({
  open,
  onClose,
  teamId,
  workspace,
  initialTab = "harnesses",
  scope = "global",
  embedded = false,
  activeTab,
}: {
  open: boolean;
  onClose: () => void;
  teamId: string;
  workspace: Workspace;
  initialTab?: Tab;
  scope?: "global" | "team";
  embedded?: boolean;
  activeTab?: Tab;
}) {
  const { t } = useI18n();
  const teamScope = scope === "team";
  const teamName =
    workspace.teams.find((team) => team.id === teamId)?.name ?? "";
  const endpoint = teamScope
    ? `/teams/${encodeURIComponent(teamId)}/capabilities`
    : "/global/capabilities";
  const harnesses = useHarnessCatalog((error) => setError(error.message));
  const [draft, setDraft] = useState<TeamCapabilities | null>(null),
    [saved, setSaved] = useState("");
  const [localTab, setTab] = useState<Tab>(initialTab),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [editor, setEditor] = useState<ModelAccess | "new" | null>(null),
    [manage, setManage] = useState<string | null>(null),
    [profileOpen, setProfileOpen] = useState<string | null>(null);
  const [installations, setInstallations] = useState<
      Record<string, Installation>
    >({}),
    [workbenches, setWorkbenches] = useState<
      Record<string, EffectiveWorkbenchProfile>
    >({}),
    [employeeProfiles, setEmployeeProfiles] = useState<
      Record<string, EffectiveModelProfile>
    >({}),
    [revision, refresh] = useState(0),
    [notice, setNotice] = useState("");
  useEffect(() => {
    if (!open) return;
    let live = true;
    setDraft(null);
    setError("");
    setNotice("");
    setEditor(null);
    setTab(initialTab);
    void api<TeamCapabilities>(endpoint)
      .then((v) => {
        if (live) {
          setDraft(v);
          setSaved(JSON.stringify(v));
        }
      })
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [open, endpoint, initialTab]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void Promise.all(
      harnesses.map(async (h) => {
        try {
          const status = await api<Installation>(
            `/harnesses/${h.id}/installation?updates=false`,
          );
          if (live) setInstallations((v) => ({ ...v, [h.id]: status }));
        } catch {
          /* A failed observation stays unknown. */
        }
      }),
    );
    return () => {
      live = false;
    };
  }, [open, revision, harnesses]);
  useEffect(() => {
    if (!open || !teamId) return;
    let live = true;
    void api<{
      workbenches: EffectiveWorkbenchProfile[];
      employees: EffectiveModelProfile[];
    }>(
      `/teams/${encodeURIComponent(teamId)}/allocation-profiles?includeDisabled=true`,
    )
      .then((res) => {
        if (!live) return;
        setWorkbenches(
          Object.fromEntries(res.workbenches.map((w) => [w.id, w])),
        );
        setEmployeeProfiles(
          Object.fromEntries(res.employees.map((e) => [e.modelKey, e])),
        );
      })
      .catch(() => {
        /* Allocation profile hints are optional if team state is unavailable. */
      });
    return () => {
      live = false;
    };
  }, [open, teamId, revision]);
  const tab = activeTab ?? localTab;
  const separateCatalog = tab === "mcp" || tab === "skills";
  const dirty = !!draft && JSON.stringify(draft) !== saved;
  const [deleting, setDeleting] = useState<ModelAccess | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const serializeCapabilities = (
    state: TeamCapabilities,
    forTeamOverride: boolean,
  ) => ({
    expectedVersion: state.version,
    enabledHarnesses: state.enabledHarnesses,
    connections: state.connections,
    preferences: state.preferences,
    modelProfiles: state.modelProfiles ?? {},
    harnessUserNotes: state.harnessUserNotes ?? {},
    disableSeedPriors: Boolean(state.disableSeedPriors),
    ...(forTeamOverride
      ? {
          expectedGlobalVersion: state.globalVersion ?? 0,
          inheritsDefaults: state.inheritsDefaults ?? true,
        }
      : {}),
  });
  const syncSavedAndDraft = (
    next: TeamCapabilities,
    mergeDraft?: (current: TeamCapabilities) => Partial<TeamCapabilities>,
  ) => {
    setSaved(JSON.stringify(next));
    setDraft((current) => {
      if (!current) return next;
      return {
        ...current,
        version: next.version,
        globalVersion: next.globalVersion,
        inheritsDefaults: next.inheritsDefaults,
        globallyDisabledConnectionIds: next.globallyDisabledConnectionIds,
        suppressedConnectionSources: next.suppressedConnectionSources,
        connectionHealth: next.connectionHealth,
        ...(mergeDraft ? mergeDraft(current) : {}),
      };
    });
  };
  async function persistImmediate(
    mutator: (base: TeamCapabilities) => TeamCapabilities,
    successNotice = t("Saved"),
  ) {
    if (busy || !draft) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const base: TeamCapabilities = saved
        ? (JSON.parse(saved) as TeamCapabilities)
        : draft;
      const target = mutator(base);
      const next = await api<TeamCapabilities>(
        teamScope
          ? `/teams/${encodeURIComponent(teamId)}/capability-overrides`
          : endpoint,
        serializeCapabilities(target, teamScope),
        "PUT",
      );
      setSaved(JSON.stringify(next));
      setDraft((current) => {
        if (!current) return next;
        return {
          ...next,
          harnessUserNotes:
            JSON.stringify(current.harnessUserNotes ?? {}) !==
            JSON.stringify(base.harnessUserNotes ?? {})
              ? current.harnessUserNotes
              : next.harnessUserNotes,
          modelProfiles:
            JSON.stringify(current.modelProfiles ?? {}) !==
            JSON.stringify(base.modelProfiles ?? {})
              ? current.modelProfiles
              : next.modelProfiles,
          preferences: {
            ...next.preferences,
            instructions:
              current.preferences.instructions !== base.preferences.instructions
                ? current.preferences.instructions
                : next.preferences.instructions,
          },
        };
      });
      setNotice(successNotice);
      void product.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function savePoolConnection(connection: ModelAccess, isNew: boolean) {
    if (!draft) return;
    setError("");
    setNotice("");
    if (!teamScope) {
      const base: TeamCapabilities = saved
        ? (JSON.parse(saved) as TeamCapabilities)
        : draft;
      const target: TeamCapabilities = {
        ...base,
        connections: [
          ...base.connections.filter((c) => c.id !== connection.id),
          connection,
        ],
      };
      const next = await api<TeamCapabilities>(
        "/global/capabilities",
        serializeCapabilities(target, false),
        "PUT",
      );
      syncSavedAndDraft(next, (current) => ({
        connections: next.connections,
        enabledHarnesses: current.enabledHarnesses,
      }));
      setEditor(null);
      setNotice(t("Saved to global model pool"));
      void product.refresh();
      return;
    }
    const globalBase = await api<TeamCapabilities>("/global/capabilities");
    const match = globalBase.connections.find(
      (g) =>
        g.id === connection.id ||
        connectionSourceIdentity(g) === connectionSourceIdentity(connection),
    );
    const seedConnections =
      !globalBase.version && !globalBase.connections.length
        ? draft.connections
        : globalBase.connections;
    const savedConn: ModelAccess = match
      ? { ...connection, id: match.id, enabled: match.enabled }
      : { ...connection, enabled: true };
    const nextGlobalConnections = [
      ...seedConnections.filter((g) => g.id !== savedConn.id),
      savedConn,
    ];
    await api<TeamCapabilities>(
      "/global/capabilities",
      serializeCapabilities(
        {
          ...globalBase,
          connections: nextGlobalConnections,
        },
        false,
      ),
      "PUT",
    );
    let nextTeam = await api<TeamCapabilities>(endpoint);
    if (isNew && nextTeam.inheritsDefaults === false) {
      const targetConn = nextTeam.connections.find(
        (c) =>
          c.id === savedConn.id ||
          connectionSourceIdentity(c) === connectionSourceIdentity(savedConn),
      );
      if (targetConn && !targetConn.enabled) {
        nextTeam = await api<TeamCapabilities>(
          `/teams/${encodeURIComponent(teamId)}/capability-overrides`,
          serializeCapabilities(
            {
              ...nextTeam,
              connections: nextTeam.connections.map((item) =>
                item.id === targetConn.id ? { ...item, enabled: true } : item,
              ),
            },
            true,
          ),
          "PUT",
        );
      }
    }
    setSaved(JSON.stringify(nextTeam));
    setDraft((current) =>
      current
        ? {
            ...nextTeam,
            harnessUserNotes: current.harnessUserNotes,
            modelProfiles: current.modelProfiles,
          }
        : nextTeam,
    );
    setEditor(null);
    setNotice(t("Saved to global model pool"));
    void product.refresh();
  }
  async function removeConnection() {
    if (!deleting || busy || !draft) return;
    setBusy(true);
    setDeleteError("");
    setError("");
    setNotice("");
    const target = deleting;
    try {
      const globalBase = await api<TeamCapabilities>("/global/capabilities");
      const match = globalBase.connections.find(
        (g) =>
          g.id === target.id ||
          connectionSourceIdentity(g) === connectionSourceIdentity(target),
      );
      if (!teamScope || match || globalBase.version > 0) {
        const removeId = match?.id ?? target.id;
        if (!match && !globalBase.connections.some((c) => c.id === removeId)) {
          setDraft(
            (current) =>
              current && {
                ...current,
                connections: current.connections.filter(
                  (c) => c.id !== target.id,
                ),
                modelProfiles: stripConnectionProfiles(
                  current.modelProfiles,
                  target.id,
                ),
              },
          );
          setDeleting(null);
          setEditor(null);
          setNotice(t("Connection deleted."));
          return;
        }
        const savedGlobal = await api<TeamCapabilities>(
          "/global/capabilities",
          {
            expectedVersion: globalBase.version,
            enabledHarnesses: globalBase.enabledHarnesses,
            connections: globalBase.connections.filter(
              (c) => c.id !== removeId,
            ),
            preferences: globalBase.preferences,
            modelProfiles: stripConnectionProfiles(
              globalBase.modelProfiles,
              removeId,
            ),
            harnessUserNotes: globalBase.harnessUserNotes ?? {},
            disableSeedPriors: Boolean(globalBase.disableSeedPriors),
          },
          "PUT",
        );
        const refreshed = teamScope
          ? await api<TeamCapabilities>(endpoint)
          : savedGlobal;
        setSaved(JSON.stringify(refreshed));
        setDraft((current) => {
          if (!current) return refreshed;
          return {
            ...refreshed,
            harnessUserNotes: current.harnessUserNotes,
            modelProfiles: stripConnectionProfiles(
              current.modelProfiles,
              target.id,
            ),
          };
        });
      } else {
        const refreshed = await api<TeamCapabilities>(
          `/teams/${encodeURIComponent(teamId)}/capabilities`,
          {
            expectedVersion: draft.version,
            enabledHarnesses: draft.enabledHarnesses,
            connections: draft.connections.filter((c) => c.id !== target.id),
            preferences: draft.preferences,
            modelProfiles: stripConnectionProfiles(
              draft.modelProfiles,
              target.id,
            ),
            harnessUserNotes: draft.harnessUserNotes ?? {},
            disableSeedPriors: Boolean(draft.disableSeedPriors),
          },
          "PUT",
        );
        setSaved(JSON.stringify(refreshed));
        setDraft(refreshed);
      }
      setDeleting(null);
      setEditor(null);
      setNotice(t("Connection deleted."));
      void product.refresh();
    } catch (e) {
      setDeleteError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await api<TeamCapabilities>(
        teamScope
          ? `/teams/${encodeURIComponent(teamId)}/capability-overrides`
          : endpoint,
        serializeCapabilities(draft, teamScope),
        "PUT",
      );
      setDraft(next);
      setSaved(JSON.stringify(next));
      setNotice(t("Saved"));
      void product.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function toggle(id: string) {
    if (!draft || busy) return;
    void persistImmediate((base) => {
      const nextHarnesses = base.enabledHarnesses.includes(id)
        ? base.enabledHarnesses.filter((v) => v !== id)
        : [...base.enabledHarnesses, id];
      if (!nextHarnesses.length) {
        throw new Error(t("Choose at least one Harness."));
      }
      return {
        ...base,
        ...(teamScope ? { inheritsDefaults: false } : {}),
        enabledHarnesses: nextHarnesses,
      };
    });
  }
  function updateHarnessNote(id: string, value: string) {
    if (!draft) return;
    setNotice("");
    const nextNotes = { ...(draft.harnessUserNotes ?? {}) };
    if (value.trim()) nextNotes[id] = value;
    else delete nextNotes[id];
    setDraft({ ...draft, harnessUserNotes: nextNotes });
  }
  function updateModelProfile(
    modelKey: string,
    patch: Partial<Pick<ModelUserProfile, "roleHint" | "disableSeedPrior">>,
  ) {
    if (!draft) return;
    setNotice("");
    const existing = draft.modelProfiles?.[modelKey];
    const roleHint =
      patch.roleHint !== undefined ? patch.roleHint : existing?.roleHint;
    const disableSeedPrior =
      patch.disableSeedPrior !== undefined
        ? patch.disableSeedPrior
        : existing?.disableSeedPrior;
    const nextProfiles = { ...(draft.modelProfiles ?? {}) };
    const hasContent =
      Boolean(roleHint?.trim()) ||
      Boolean(disableSeedPrior) ||
      Boolean(existing?.traits);
    if (hasContent) {
      nextProfiles[modelKey] = {
        ...(existing?.traits ? { traits: existing.traits } : {}),
        ...(roleHint?.trim() ? { roleHint } : {}),
        ...(disableSeedPrior ? { disableSeedPrior: true } : {}),
        updatedAt: new Date().toISOString(),
      };
    } else {
      delete nextProfiles[modelKey];
    }
    setDraft({ ...draft, modelProfiles: nextProfiles });
  }
  const body = (
    <>
      {!editor && !embedded && (
        <div
          className="cap-tabs"
          inert={busy}
          role="tablist"
          aria-label={t("Team capabilities")}
        >
          {capabilityTabs.map(([id, label], index) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              id={`cap-tab-${id}`}
              aria-controls={`cap-panel-${id}`}
              onKeyDown={(e) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
                  return;
                e.preventDefault();
                const count = capabilityTabs.length;
                const next =
                  capabilityTabs[
                    e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? count - 1
                        : (index + (e.key === "ArrowRight" ? 1 : count - 1)) %
                          count
                  ][0];
                setTab(next);
                document.getElementById(`cap-tab-${next}`)?.focus();
              }}
              onClick={() => {
                setTab(id);
                setNotice("");
              }}
            >
              {t(label)}
            </button>
          ))}
        </div>
      )}
      {!draft ? (
        <div className="cap-loading" role="status">
          {error || t("Loading…")}
        </div>
      ) : editor ? (
        <ConnectionEditor
          key={editor === "new" ? "new" : editor.id}
          teamId={teamId}
          initial={editor === "new" ? null : editor}
          onCancel={() => setEditor(null)}
          connections={draft.connections}
          onDelete={
            editor !== "new"
              ? () => {
                  setDeleteError("");
                  setDeleting(editor);
                }
              : undefined
          }
          onSave={(connection) =>
            savePoolConnection(connection, editor === "new")
          }
        />
      ) : (
        <>
          <div
            className="cap-body"
            inert={busy}
            role={embedded ? undefined : "tabpanel"}
            id={embedded ? undefined : `cap-panel-${tab}`}
            aria-labelledby={embedded ? undefined : `cap-tab-${tab}`}
          >
            {teamScope && !separateCatalog && (
              <div className="cap-scope-bar">
                <SegmentedControl
                  label={t("Configuration source")}
                  value={
                    (draft.inheritsDefaults ?? true) ? "inherit" : "custom"
                  }
                  options={[
                    { value: "inherit", label: t("Follow global defaults") },
                    { value: "custom", label: t("Custom for this team") },
                  ]}
                  onChange={(mode) =>
                    void persistImmediate((base) => ({
                      ...base,
                      inheritsDefaults: mode === "inherit",
                    }))
                  }
                />
                <span className="cap-scope-hint">
                  {t(
                    (draft.inheritsDefaults ?? true)
                      ? "Following global defaults. Toggle any switch below to customize for this team."
                      : "Customized for this team. Adding or removing connections still updates the global model pool.",
                  )}
                </span>
              </div>
            )}
            {tab === "skills" && (
              <GlobalSkillSettings
                key={endpoint}
                teamId={teamScope ? teamId : undefined}
              />
            )}
            {tab === "mcp" && (
              <McpSettings
                key={endpoint}
                teamId={teamScope ? teamId : undefined}
              />
            )}
            {tab === "harnesses" && (
              <>
                <div className="cap-harness-list">
                  {harnesses.map((h) => {
                    const selected = draft.enabledHarnesses.includes(h.id),
                      status = installations[h.id];
                    return (
                      <div
                        key={h.id}
                        className={`cap-harness ${selected ? "selected" : ""}`}
                      >
                        <div className="cap-harness-row">
                          <div className="cap-harness-info">
                            <strong>{h.name}</strong>
                            <span className="cap-install-status">
                              {!status ? (
                                t("Checking…")
                              ) : status.installed ? (
                                <>
                                  <i />
                                  {t("Installed")}
                                  {status.version && ` · ${status.version}`}
                                </>
                              ) : (
                                t("Not installed")
                              )}
                            </span>
                          </div>
                          <div className="cap-harness-actions">
                            <button
                              type="button"
                              className="text-button cap-manage"
                              aria-expanded={manage === h.id}
                              onClick={() =>
                                setManage(manage === h.id ? null : h.id)
                              }
                            >
                              {t(
                                status?.installed
                                  ? "Manage installation"
                                  : "Install on device",
                              )}
                              <ChevronDown size={15} />
                            </button>
                            <Switch
                              checked={selected}
                              disabled={busy}
                              onCheckedChange={() => toggle(h.id)}
                              ariaLabel={t("Allow {name}", { name: h.name })}
                            />
                          </div>
                        </div>
                        <Disclosure open={manage === h.id}>
                          <div className="cap-install-detail">
                            {manage === h.id && (
                              <>
                                <HarnessInstallation
                                  harness={h.id}
                                  onInstalled={() => refresh((v) => v + 1)}
                                />
                                {workbenches[h.id]?.specialCapabilities
                                  ?.length ? (
                                  <div className="cap-observed-caps">
                                    <span className="cap-observed-label">
                                      {t("Observed capabilities")}
                                    </span>
                                    <div className="cap-model-chips">
                                      {workbenches[
                                        h.id
                                      ].specialCapabilities.map((cap) => (
                                        <span
                                          key={cap.key}
                                          className={`cap-badge status-${cap.status}`}
                                          title={cap.note}
                                        >
                                          {t(`capability.${cap.key}`)} ·{" "}
                                          {t(`capabilityStatus.${cap.status}`)}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                ) : null}
                                <label className="cap-profile-note">
                                  <span>{t("Workbench note")}</span>
                                  <input
                                    type="text"
                                    maxLength={300}
                                    value={draft.harnessUserNotes?.[h.id] ?? ""}
                                    onChange={(e) =>
                                      updateHarnessNote(h.id, e.target.value)
                                    }
                                    placeholder={t(
                                      "Optional guidance for Host when assigning this Harness",
                                    )}
                                  />
                                </label>
                              </>
                            )}
                          </div>
                        </Disclosure>
                      </div>
                    );
                  })}
                </div>
                {!draft.enabledHarnesses.length && (
                  <p role="alert" className="form-error">
                    {t("Choose at least one Harness.")}
                  </p>
                )}
              </>
            )}
            {tab === "connections" && (
              <>
                <div className="cap-intro cap-intro-row">
                  <div>
                    <h3>{t(teamScope ? "Models" : "Global model pool")}</h3>
                    <p>
                      {t(
                        teamScope
                          ? "Choose which connections from the shared pool this team can use."
                          : "Shared connections available to every team in this workspace.",
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => setEditor("new")}
                  >
                    <Plus size={15} />
                    {t("Add connection")}
                  </button>
                </div>
                <div className="cap-connections">
                  {draft.connections.map((c) => {
                    const globallyDisabled =
                      draft.globallyDisabledConnectionIds?.includes(c.id) ??
                      false;
                    return (
                      <article
                        className={`cap-connection ${!c.enabled ? "disabled" : ""}`}
                        key={c.id}
                      >
                        <div className="cap-connection-header">
                          <span className="cap-connection-icon">
                            {c.kind === "api" ? (
                              <KeyRound size={18} />
                            ) : (
                              <Layers size={18} />
                            )}
                          </span>
                          <div className="cap-connection-title">
                            <h4>
                              {c.name === "ChatGPT"
                                ? t(connectionSource(c))
                                : c.name}
                            </h4>
                            {c.name !== "ChatGPT" && (
                              <span>{t(connectionSource(c))}</span>
                            )}
                            {globallyDisabled && (
                              <span className="cap-disabled-pill">
                                {t("Disabled in global settings")}
                              </span>
                            )}
                            {draft.connectionHealth?.[c.id]?.status ===
                              "auth_expired" && (
                              <span role="status" className="cap-health-alert">
                                {t(
                                  c.kind === "api"
                                    ? "The model provider denied access."
                                    : "Authorization expired. Sign in again.",
                                )}
                              </span>
                            )}
                          </div>
                          <div className="cap-connection-actions">
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busy}
                              onClick={() => setEditor(c)}
                            >
                              {t("Edit")}
                            </button>
                            <Switch
                              checked={c.enabled}
                              disabled={busy || globallyDisabled}
                              ariaLabel={
                                globallyDisabled
                                  ? t("Disabled in global settings")
                                  : t("Allow {name}", {
                                      name:
                                        c.name === "ChatGPT"
                                          ? t(connectionSource(c))
                                          : c.name,
                                    })
                              }
                              onCheckedChange={() =>
                                void persistImmediate((base) => ({
                                  ...base,
                                  ...(teamScope
                                    ? { inheritsDefaults: false }
                                    : {}),
                                  connections: base.connections.map((item) =>
                                    item.id === c.id
                                      ? { ...item, enabled: !item.enabled }
                                      : item,
                                  ),
                                }))
                              }
                            />
                          </div>
                        </div>
                        {!!c.models.length && (
                          <>
                            <div className="cap-model-chips">
                              {c.models.map((m) => (
                                <span key={m}>{m}</span>
                              ))}
                            </div>
                            <Disclosure open={profileOpen === c.id}>
                              {profileOpen === c.id && (
                                <div className="cap-model-profiles">
                                  {c.models.map((m) => {
                                    const modelKey = `${c.id}::${m}`;
                                    const userProfile =
                                      draft.modelProfiles?.[modelKey];
                                    const effective =
                                      employeeProfiles[modelKey];
                                    const priorId = `cap-prior-${c.id}-${m}`;
                                    return (
                                      <div
                                        key={modelKey}
                                        className="cap-model-profile-row"
                                      >
                                        <div className="cap-model-profile-head">
                                          <strong>{m}</strong>
                                          {effective?.effectiveSummary
                                            ?.source &&
                                            effective.effectiveSummary
                                              .source !== "none" && (
                                              <small>
                                                {t(
                                                  `profileSource.${effective.effectiveSummary.source}`,
                                                )}
                                              </small>
                                            )}
                                        </div>
                                        <input
                                          type="text"
                                          maxLength={200}
                                          aria-label={t(
                                            "Role hint for {model}",
                                            { model: m },
                                          )}
                                          value={userProfile?.roleHint ?? ""}
                                          onChange={(e) =>
                                            updateModelProfile(modelKey, {
                                              roleHint: e.target.value,
                                            })
                                          }
                                          placeholder={
                                            effective?.effectiveSummary?.note ||
                                            t(
                                              "Optional role hint (e.g. architecture, batch editing, review)",
                                            )
                                          }
                                        />
                                        <div className="cap-prior-toggle">
                                          <Switch
                                            id={priorId}
                                            checked={Boolean(
                                              userProfile?.disableSeedPrior,
                                            )}
                                            onCheckedChange={(checked) =>
                                              updateModelProfile(modelKey, {
                                                disableSeedPrior: checked,
                                              })
                                            }
                                          />
                                          <label htmlFor={priorId}>
                                            {t("Ignore built-in prior")}
                                          </label>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </Disclosure>
                          </>
                        )}
                        <div className="cap-connection-footer">
                          {!!c.models.length ? (
                            <button
                              type="button"
                              className="text-button cap-roles-toggle"
                              aria-expanded={profileOpen === c.id}
                              onClick={() =>
                                setProfileOpen(
                                  profileOpen === c.id ? null : c.id,
                                )
                              }
                            >
                              {t("Model roles")}
                              <ChevronDown size={14} />
                            </button>
                          ) : (
                            <span />
                          )}
                          <button
                            className="text-button danger-text"
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setDeleteError("");
                              setDeleting(c);
                            }}
                          >
                            <Trash2 size={14} />
                            {t("Delete connection")}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
                {!draft.connections.length && (
                  <div className="cap-empty">
                    <KeyRound size={28} />
                    <h4>{t("Connect your first models")}</h4>
                    <p>
                      {t(
                        "Use an existing subscription or add an API key from your provider.",
                      )}
                    </p>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => setEditor("new")}
                    >
                      <Plus size={15} />
                      {t("Add connection")}
                    </button>
                  </div>
                )}
                <p className="cap-footnote">
                  {t(
                    "API keys stay encrypted on this device. Host sees available models and connections, never the key.",
                  )}
                </p>
              </>
            )}
            {tab === "preferences" && (
              <>
                {!teamScope && <ResourceReleaseSetting />}
                <fieldset className="cap-priority cap-worker-policy">
                  <legend>{t("Worker permission policy")}</legend>
                  <div>
                    {(
                      [
                        [
                          "request",
                          "Approval on demand",
                          "New members start read-only. Host asks in the conversation before expanding permissions.",
                        ],
                        [
                          "autonomous",
                          "Autonomous execution",
                          "Host manages worker permissions and prefers the highest supported access for new members.",
                        ],
                      ] as const
                    ).map(([value, label, help]) => (
                      <label
                        key={value}
                        className={
                          (draft.preferences.workerPolicy ?? "request") ===
                          value
                            ? "selected"
                            : ""
                        }
                      >
                        <input
                          type="radio"
                          name="worker-policy"
                          value={value}
                          checked={
                            (draft.preferences.workerPolicy ?? "request") ===
                            value
                          }
                          onChange={() =>
                            setDraft({
                              ...draft,
                              preferences: {
                                ...draft.preferences,
                                workerPolicy: value,
                              },
                            })
                          }
                        />
                        <strong>{t(label)}</strong>
                        <span>{t(help)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="cap-priority">
                  <legend>{t("When choosing models")}</legend>
                  <div>
                    {(
                      [
                        [
                          "economy",
                          "Keep costs down",
                          "Prefer lighter options when they can do the job.",
                        ],
                        [
                          "balanced",
                          "Balance cost and quality",
                          "Choose according to the task.",
                        ],
                        [
                          "quality",
                          "Prioritize quality",
                          "Use stronger options when they improve the result.",
                        ],
                      ] as const
                    ).map(([value, label, help]) => (
                      <label
                        className={
                          draft.preferences.priority === value ? "selected" : ""
                        }
                        key={value}
                      >
                        <input
                          type="radio"
                          name="cap-priority"
                          value={value}
                          checked={draft.preferences.priority === value}
                          onChange={() =>
                            setDraft({
                              ...draft,
                              preferences: {
                                ...draft.preferences,
                                priority: value,
                              },
                            })
                          }
                        />
                        <strong>{t(label)}</strong>
                        <span>{t(help)}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="cap-preference-toggle">
                  <span>
                    <strong>{t("Prefer existing subscriptions")}</strong>
                    <small>
                      {t(
                        "When suitable, use subscribed models before metered API access.",
                      )}
                    </small>
                  </span>
                  <Switch
                    checked={draft.preferences.preferSubscription}
                    disabled={busy}
                    ariaLabel={t("Prefer existing subscriptions")}
                    onCheckedChange={(checked) =>
                      void persistImmediate((base) => ({
                        ...base,
                        ...(teamScope ? { inheritsDefaults: false } : {}),
                        preferences: {
                          ...base.preferences,
                          preferSubscription: checked,
                        },
                      }))
                    }
                  />
                </div>
                <div className="cap-preference-toggle">
                  <span>
                    <strong>{t("Ignore built-in model priors")}</strong>
                    <small>
                      {t(
                        "Use only your role hints and observed team track records when assigning models.",
                      )}
                    </small>
                  </span>
                  <Switch
                    checked={Boolean(draft.disableSeedPriors)}
                    disabled={busy}
                    ariaLabel={t("Ignore built-in model priors")}
                    onCheckedChange={(checked) =>
                      void persistImmediate((base) => ({
                        ...base,
                        ...(teamScope ? { inheritsDefaults: false } : {}),
                        disableSeedPriors: checked,
                      }))
                    }
                  />
                </div>
                <label className="cap-freeform">
                  <span>
                    {t("Anything else Host should consider?")} (Agent.md)
                  </span>
                  <textarea
                    maxLength={3000}
                    rows={3}
                    value={draft.preferences.instructions}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        preferences: {
                          ...draft.preferences,
                          instructions: e.target.value,
                        },
                      })
                    }
                    placeholder={t(
                      "For example: keep routine changes lightweight; spend more effort on difficult debugging.",
                    )}
                  />
                </label>
              </>
            )}
          </div>
          {!separateCatalog && (
            <footer className="cap-footer">
              <div aria-live="polite">
                {error ? (
                  <span className="form-error">{t(error)}</span>
                ) : notice ? (
                  <span className="cap-success">
                    <Check size={14} />
                    {notice}
                  </span>
                ) : (
                  <span>{dirty ? t("Unsaved changes") : null}</span>
                )}
              </div>
              <button
                className="primary-button"
                onClick={() => void save()}
                disabled={busy || !dirty || !draft.enabledHarnesses.length}
              >
                {busy ? <LoaderCircle className="spinner" size={15} /> : null}
                {t(busy ? "Saving…" : "Save settings")}
              </button>
            </footer>
          )}
        </>
      )}
      <Modal
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setDeleting(null);
            setDeleteError("");
          }
        }}
        title={t("Delete connection")}
      >
        <div className="form-body">
          <p>{t("Delete “{title}”?", { title: deleting?.name ?? "" })}</p>
          <p>
            {t(
              "This removes the connection from the global model pool and all teams immediately. Execution history and stored credentials are kept.",
            )}
          </p>
          {deleteError && (
            <p className="form-error" role="alert">
              {t(deleteError)}
            </p>
          )}
        </div>
        <div className="form-footer">
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => {
              setDeleting(null);
              setDeleteError("");
            }}
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="primary-button danger-button"
            disabled={busy}
            onClick={() => void removeConnection()}
          >
            {busy ? <LoaderCircle className="spinner" size={15} /> : null}
            {t(busy ? "Deleting…" : "Delete")}
          </button>
        </div>
      </Modal>
    </>
  );
  if (embedded)
    return (
      <section className="capability-modal embedded-settings">{body}</section>
    );
  return (
    <Modal
      open={open}
      onOpenChange={(v) => !v && !busy && onClose()}
      title={
        teamScope
          ? t("Team capabilities for {name}", { name: teamName })
          : t("Global capabilities")
      }
      className="capability-modal"
    >
      {body}
    </Modal>
  );
}

function ConnectionEditor({
  teamId,
  initial,
  onCancel,
  onSave,
  onDelete,
  connections,
}: {
  teamId: string;
  initial: ModelAccess | null;
  onCancel: () => void;
  onSave: (c: ModelAccess) => Promise<void> | void;
  onDelete?: () => void;
  connections: ModelAccess[];
}) {
  const { t } = useI18n();

  const [draft, setDraft] = useState<ModelAccess>(() =>
    initial
      ? structuredClone(initial)
      : {
          id: crypto.randomUUID(),
          name: "",
          kind: "api",
          enabled: true,
          subscriptionHarness: null,
          endpoints: { "chat-completions": "" },
          credentialEnv: null,
          models: [],
        },
  );
  const [secret, setSecret] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [advanced, setAdvanced] = useState(false),
    [catalog, setCatalog] = useState<NonNullable<HarnessInspection["models"]>>(
      [],
    ),
    [followCatalog, setFollowCatalog] = useState(!initial?.models.length);
  const subscriptionId =
    draft.kind === "subscription" ? subscriptionCatalogId(draft) : null;
  const subscription = useSubscriptionCatalog(subscriptionId);
  const selectedModels =
    draft.kind === "subscription" && followCatalog
      ? [
          ...new Set([
            ...subscription.models.map((model) => model.model),
            ...draft.models,
          ]),
        ]
      : draft.models;
  const primary = (Object.keys(draft.endpoints)[0] ??
    "chat-completions") as ConnectionProtocol;
  async function credential() {
    if (!secret.trim()) return draft.credentialEnv;
    const r = await api<{ reference: string }>(
      `/product/teams/${teamId}/credential`,
      { secret: secret.trim(), purpose: "connection" },
      "PUT",
    );
    setSecret("");
    setDraft((v) => ({ ...v, credentialEnv: r.reference }));
    return r.reference;
  }
  async function loadModels() {
    setBusy(true);
    setError("");
    try {
      const reference = await credential();
      if (!reference) throw new Error(t("Enter an API key first."));
      const result = await api<{ models: string[] }>(
        `/teams/${teamId}/model-catalog`,
        {
          endpoints: Object.fromEntries(
            Object.entries(draft.endpoints).filter(([, url]) => url.trim()),
          ),
          credentialEnv: reference,
        },
      );
      setCatalog(
        result.models.map((model) => ({
          model,
          name: model,
          provider:
            modelProvider({ model, name: model }) === "Other providers"
              ? draft.name || t("API connection")
              : modelProvider({ model, name: model }),
        })),
      );
      if (!result.models.length)
        setError(
          t("No model list returned. You can enter model IDs directly."),
        );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (!draft.name.trim())
        throw new Error(t("Give this connection a name."));
      if (draft.kind === "subscription" && !draft.subscriptionHarness) {
        if (!draft.chatgptAccountId)
          throw new Error(t("Continue with ChatGPT first."));
      }
      if (!selectedModels.length) throw new Error(t("Add at least one model."));
      if (selectedModels.length > 100)
        throw new Error(t("Select up to {count} models.", { count: 100 }));
      const endpoints = Object.fromEntries(
        Object.entries(draft.endpoints).filter(([, url]) => url.trim()),
      );
      const source = (c: ModelAccess) =>
        c.chatgptAccountId
          ? `chatgpt:${c.chatgptAccountId}`
          : c.kind === "subscription"
            ? `native:${c.subscriptionHarness}`
            : JSON.stringify(
                Object.entries(c.endpoints)
                  .filter(([, url]) => url.trim())
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([protocol, url]) => [
                    protocol,
                    url.trim().replace(/\/+$/, ""),
                  ]),
              );
      if (
        (!initial || source(initial) !== source(draft)) &&
        connections.some(
          (c) => c.id !== draft.id && source(c) === source(draft),
        )
      )
        throw new Error(
          t(
            "This source already has a connection. Edit the existing connection instead.",
          ),
        );
      const ref = draft.kind === "api" ? await credential() : null;
      if (draft.kind === "api" && !ref)
        throw new Error(t("Enter an API key first."));
      if (draft.kind === "api" && !Object.keys(endpoints).length)
        throw new Error(t("Enter the API address."));
      await onSave({
        ...draft,
        models: selectedModels,
        name: draft.name.trim(),
        credentialEnv: ref,
        endpoints,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="cap-editor-heading">
        <button
          className="icon-button"
          onClick={onCancel}
          aria-label={t("Back to connections")}
        >
          <ArrowLeft size={18} />
        </button>
        <h3>{t(initial ? "Edit connection" : "Add connection")}</h3>
      </div>
      <form
        className="cap-body cap-editor"
        inert={busy}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        id="cap-connection-form"
      >
        <div
          className="cap-connection-type"
          role="group"
          aria-label={t("Connection method")}
        >
          {(["api", "subscription"] as const).map((kind) => (
            <button
              type="button"
              aria-pressed={draft.kind === kind}
              key={kind}
              onClick={() => {
                if (draft.kind === kind) return;
                setDraft({
                  ...draft,
                  kind,
                  models: [],
                  endpoints: kind === "api" ? { "chat-completions": "" } : {},
                  credentialEnv: null,
                  subscriptionHarness: null,
                  chatgptAccountId: null,
                });
                setCatalog([]);
                setFollowCatalog(true);
                setSecret("");
                setError("");
              }}
            >
              {kind === "api" ? <KeyRound size={15} /> : <Layers size={15} />}{" "}
              {t(kind === "api" ? "API connection" : "Subscription account")}
            </button>
          ))}
        </div>
        <label className="cap-field">
          <span>{t("Connection name")}</span>
          <input
            required
            maxLength={100}
            value={draft.name}
            placeholder={t("For example: My models")}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        {draft.kind === "api" ? (
          <>
            <label className="cap-field">
              <span>{t("API address")}</span>
              <input
                type="url"
                required
                value={draft.endpoints[primary] ?? ""}
                placeholder="https://provider.example/v1"
                onChange={(e) => {
                  setDraft({
                    ...draft,
                    endpoints: {
                      ...draft.endpoints,
                      [primary]: e.target.value,
                    },
                  });
                  setCatalog([]);
                }}
              />
            </label>
            <label className="cap-field">
              <span>
                API Key{" "}
                {draft.credentialEnv && (
                  <small>{t("Saved on this device")}</small>
                )}
              </span>
              <input
                type="password"
                autoComplete="new-password"
                value={secret}
                placeholder={t(
                  draft.credentialEnv
                    ? "Leave blank to keep the saved credential"
                    : "Paste your API key",
                )}
                onChange={(e) => setSecret(e.target.value)}
              />
            </label>
            <button
              className="cap-disclosure-trigger"
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <ChevronDown
                size={14}
                style={{ transform: advanced ? "rotate(180deg)" : undefined }}
              />
              {t("API compatibility settings")}
            </button>
            <Disclosure open={advanced}>
              <div className="cap-api-options">
                <label className="cap-field">
                  <span>{t("Primary API format")}</span>
                  <FieldSelect
                    value={primary}
                    onValueChange={(value) => {
                      const p = value as ConnectionProtocol;
                      setDraft({
                        ...draft,
                        endpoints: { [p]: draft.endpoints[primary] ?? "" },
                      });
                      setCatalog([]);
                    }}
                  >
                    {protocols.map((p) => (
                      <option key={p} value={p}>
                        {protocolNames[p]}
                      </option>
                    ))}
                  </FieldSelect>
                </label>
                {protocols
                  .filter((p) => p !== primary)
                  .map((p) => (
                    <label className="cap-field" key={p}>
                      <span>
                        {protocolNames[p]} <small>{t("Optional")}</small>
                      </span>
                      <input
                        type="url"
                        value={draft.endpoints[p] ?? ""}
                        placeholder="https://provider.example/v1"
                        onChange={(e) => {
                          const endpoints = { ...draft.endpoints };
                          if (e.target.value) endpoints[p] = e.target.value;
                          else delete endpoints[p];
                          setDraft({ ...draft, endpoints });
                        }}
                      />
                    </label>
                  ))}
              </div>
            </Disclosure>
          </>
        ) : (
          <>
            <div className="cap-account-options">
              {[
                { id: "chatgpt", name: "ChatGPT" },
                { id: "codex", name: "Codex local sign-in" },
                { id: "claude-code", name: "Claude" },
                { id: "grok", name: "Grok" },
                { id: "antigravity", name: "Antigravity" },
              ].map((a) => (
                <button
                  type="button"
                  key={a.id}
                  aria-pressed={
                    (draft.subscriptionHarness ?? "chatgpt") === a.id
                  }
                  onClick={() => {
                    if ((draft.subscriptionHarness ?? "chatgpt") === a.id)
                      return;
                    setDraft({
                      ...draft,
                      subscriptionHarness: a.id === "chatgpt" ? null : a.id,
                      chatgptAccountId: null,
                      models: [],
                    });
                    setFollowCatalog(true);
                    setError("");
                  }}
                >
                  {t(a.name)}
                  {(draft.subscriptionHarness ?? "chatgpt") === a.id && (
                    <Check size={14} />
                  )}
                </button>
              ))}
            </div>
            {!draft.subscriptionHarness ? (
              <ChatGPTConnection
                value={draft.chatgptAccountId}
                onChange={(id) => {
                  if (id !== draft.chatgptAccountId) {
                    setDraft((v) => ({
                      ...v,
                      chatgptAccountId: id,
                      models: [],
                    }));
                    setFollowCatalog(true);
                    setError("");
                  }
                }}
                onChanged={subscription.refresh}
              />
            ) : draft.subscriptionHarness === "codex" ? (
              <CodexAccount
                inspection={subscription.inspection}
                onChanged={subscription.refresh}
              />
            ) : (
              draft.subscriptionHarness && (
                <HarnessAccount
                  harness={draft.subscriptionHarness}
                  model={selectedModels[0] ?? null}
                  onChanged={subscription.refresh}
                />
              )
            )}
          </>
        )}
        {draft.kind === "subscription" ? (
          <SubscriptionModelList
            key={subscriptionId ?? "unselected"}
            models={subscription.models}
            selected={selectedModels}
            loading={subscription.loading}
            error={subscription.error}
            connected={!!subscriptionId}
            onRefresh={subscription.refresh}
            onChange={(models, all = false) => {
              setDraft((value) => ({ ...value, models }));
              setFollowCatalog(all);
              setError("");
            }}
          />
        ) : (
          <div className="cap-model-section">
            <div>
              <h4>{t("Models available to Host")}</h4>
              {draft.kind === "api" && (
                <button
                  className="text-button"
                  type="button"
                  disabled={busy}
                  onClick={() => void loadModels()}
                >
                  {busy ? <LoaderCircle size={13} className="spinner" /> : null}
                  {t("Load model list")}
                </button>
              )}
            </div>
            <div className="cap-model-chips">
              {draft.models.map((m) => (
                <span key={m}>
                  {m}
                  <button
                    type="button"
                    aria-label={t("Remove {name}", { name: m })}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        models: draft.models.filter((v) => v !== m),
                      })
                    }
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
            <ModelPicker
              label={t("Add model…")}
              value={null}
              models={catalog}
              onChange={(model) => {
                if (model && !draft.models.includes(model))
                  setDraft({ ...draft, models: [...draft.models, model] });
              }}
            />
          </div>
        )}
      </form>
      <footer className="cap-footer">
        {onDelete && (
          <button
            type="button"
            className="text-button danger-text"
            disabled={busy}
            onClick={onDelete}
          >
            <Trash2 size={14} />
            {t("Delete connection")}
          </button>
        )}
        <div role={error ? "alert" : undefined}>
          {error ? <span className="form-error">{t(error)}</span> : null}
        </div>
        <button
          type="button"
          className="secondary-button"
          onClick={onCancel}
          disabled={busy}
        >
          {t("Cancel")}
        </button>
        <button
          type="submit"
          form="cap-connection-form"
          className="primary-button"
          disabled={busy || (followCatalog && subscription.loading)}
        >
          {t(initial ? "Apply changes" : "Add connection")}
        </button>
      </footer>
    </>
  );
}

function CodexAccount({
  inspection,
  onChanged,
}: {
  inspection: HarnessInspection | null;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const [login, setLogin] = useState<{ loginId: string; url: string } | null>(
      null,
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!login) return;
    const timer = setInterval(onChanged, 3000);
    return () => clearInterval(timer);
  }, [login, onChanged]);
  useEffect(() => {
    if (inspection?.authenticated) setLogin(null);
  }, [inspection?.authenticated]);
  return (
    <div className="cap-codex-account">
      <span>
        {inspection
          ? t(
              inspection.authenticated
                ? "Signed in"
                : inspection.installed === false
                  ? "Not installed"
                  : "Not signed in",
            )
          : t("Checking…")}
      </span>
      <button
        type="button"
        className="secondary-button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError("");
          void api<{ loginId: string; url: string }>(
            "/product/harnesses/codex/login",
            {},
          )
            .then(setLogin)
            .catch((e) => setError(e.message))
            .finally(() => setBusy(false));
        }}
      >
        {t(
          inspection?.authenticated ? "Sign in to another account" : "Sign in",
        )}
      </button>
      {login && (
        <a href={login.url} target="_blank" rel="noreferrer">
          {t("Continue in browser")} ↗
        </a>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </div>
  );
}
