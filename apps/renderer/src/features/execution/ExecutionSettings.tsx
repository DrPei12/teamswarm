import { FieldSelect } from "../../design-system/components/FieldSelect";
import { lazy, Suspense, useEffect, useId, useState } from "react";
import { Tabs } from "radix-ui";
import { DeviceResourceSettings } from "../settings/DeviceResourceSettings";
import { HostModelSettings } from "../settings/HostModelSettings";
import { AnimatePresence, motion } from "motion/react";
import { ButtonGlass, useReducedEffects } from "../../design-system/Effects";
import { WorkspaceBackdrop } from "../../design-system/WorkspaceBackdrop";
import {
  AlertCircle,
  ArrowRight,
  ChevronDown,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Settings2,
} from "lucide-react";
import type { RuntimeSettings } from "@team/contracts/runtime";
import type { Workspace } from "../../state/store";
import {
  CapabilitySettings,
  capabilityTabs,
} from "../settings/CapabilitySettings";
import { SwarmMark } from "../../design-system/components/SwarmMark";
import { product } from "../../services/service";
import { useI18n } from "../../i18n/i18n";
import { Modal } from "../../shared/ui";

const AllocationSettings = lazy(() =>
  import("../settings/AllocationSettings").then(({ AllocationSettings }) => ({
    default: AllocationSettings,
  })),
);

export function Startup({
  state,
}: {
  state: {
    workspace: Workspace | null;
    loading: boolean;
    error: string;
    connectionError: boolean;
  };
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const chat = await product.createIndependentChat(t("New chat"));
      location.hash = `/team/${chat.teamId}/chat/${chat.id}`;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="startup">
      <WorkspaceBackdrop />
      <div className="startup-brand">
        <SwarmMark />
        TeamSwarm
      </div>
      <section className="startup-content" aria-label={t("Workspace")}>
        {state.loading ? (
          <div className="startup-loading" role="status">
            <LoaderCircle className="spinner" size={24} />
            <span>{t("Opening workspace…")}</span>
          </div>
        ) : state.error ? (
          <>
            <h1>
              {t(
                state.connectionError
                  ? "Open your workspace"
                  : "Couldn’t open workspace",
              )}
            </h1>
            <p role="alert">{t(state.error)}</p>
            {state.connectionError && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const code = String(
                    new FormData(e.currentTarget).get("code"),
                  ).trim();
                  location.hash = `connect=${code}`;
                  await product.start();
                }}
              >
                <label>
                  {t("Connection code")}
                  <input
                    name="code"
                    type="password"
                    autoComplete="off"
                    required
                  />
                </label>
                <button className="primary-button">{t("Connect")}</button>
              </form>
            )}
            <button
              className="secondary-button"
              onClick={() => void product.start()}
            >
              {t("Try again")}
            </button>
          </>
        ) : (
          <>
            <SwarmMark size={64} animated />
            <h1>TeamSwarm</h1>
            <p>{t("What shall we work on?")}</p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void create();
              }}
            >
              {error && (
                <p role="alert" className="form-error">
                  {t(error)}
                </p>
              )}
              <button
                className="primary-button"
                data-glass-host
                disabled={busy}
              >
                <ButtonGlass />
                {busy ? (
                  <LoaderCircle className="spinner" size={17} />
                ) : (
                  <ArrowRight size={17} />
                )}{" "}
                {t("New chat")}
              </button>
            </form>
            <div className="startup-language">
              <button
                onClick={() =>
                  product.update((w) => ({ ...w, language: "en" }))
                }
              >
                English
              </button>
              <span>·</span>
              <button
                onClick={() =>
                  product.update((w) => ({ ...w, language: "zh-CN" }))
                }
              >
                简体中文
              </button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

type ExecutionSettingsProps = {
  open: boolean;
  onClose: () => void;
  teamId: string;
  workspace: Workspace;
  initialTab?: "harnesses" | "connections" | "runtime";
  scope?: "team" | "global";
};
export function ExecutionSettings(props: ExecutionSettingsProps) {
  return props.open ? <ExecutionSettingsContent {...props} /> : null;
}
function TeamRuntimeForm({
  teamId,
  workspace,
  onDone,
  cancelLabel = "Cancel",
}: {
  teamId: string;
  workspace: Workspace;
  onDone: () => void;
  cancelLabel?: string;
}) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [timeLimit, setTimeLimit] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);
  useEffect(() => {
    const next = workspace.executions?.[teamId]?.settings ?? null;
    setSettings(next);
    const seconds = next?.timeoutSeconds;
    setTimeLimit(seconds == null ? "" : String(seconds / 60));
    setError("");
    setSavedNotice(false);
  }, [teamId, workspace]);
  if (!settings) return null;
  return (
    <form
      className="execution-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const seconds = Math.round(Number(timeLimit) * 60);
        if (
          !timeLimit.trim() ||
          !Number.isFinite(seconds) ||
          seconds < 10 ||
          seconds > 3600
        ) {
          setError(t("Enter a duration from 10 seconds to 60 minutes."));
          return;
        }
        setBusy(true);
        setError("");
        setSavedNotice(false);
        try {
          await product.saveSettings(teamId, {
            ...settings,
            timeoutSeconds: seconds,
          });
          setSavedNotice(true);
          if (cancelLabel === "Cancel") onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="form-body">
        <h3>{t("Team runtime")}</h3>
        <div className="directory-field">
          <div className="directory-label">
            <label htmlFor={`execution-workspace-${teamId}`}>
              {t("Project folder")}
            </label>
            {window.teamswarmDesktop && (
              <button
                type="button"
                className="directory-picker"
                onClick={async () => {
                  const directory =
                    await window.teamswarmDesktop!.chooseDirectory();
                  if (directory)
                    setSettings({ ...settings, workspace: directory });
                }}
              >
                {t("Browse…")}
              </button>
            )}
          </div>
          <input
            id={`execution-workspace-${teamId}`}
            value={settings.workspace}
            onChange={(e) => {
              setSavedNotice(false);
              setSettings({ ...settings, workspace: e.target.value });
            }}
            required
            spellCheck={false}
          />
        </div>
        <label>
          {t("Session mode")}
          <FieldSelect
            aria-label={t("Session mode")}
            value={settings.sessionLongevityMode ?? "standard"}
            disabled={busy}
            onValueChange={(value) => {
              if (value === "standard" || value === "high-efficiency") {
                setSavedNotice(false);
                setSettings(
                  (old) => old && { ...old, sessionLongevityMode: value },
                );
              }
            }}
          >
            <option value="standard">{t("Standard mode")}</option>
            <option value="high-efficiency">{t("High-efficiency mode")}</option>
          </FieldSelect>
          <small>
            {t(
              settings.sessionLongevityMode === "high-efficiency"
                ? "Refresh sessions earlier during long-running work."
                : "Keep the current session longer when work can continue.",
            )}
          </small>
        </label>
        <label>
          {t("Time limit per turn (minutes)")}
          <input
            type="number"
            inputMode="decimal"
            min={10 / 60}
            max={60}
            step="any"
            required
            disabled={busy}
            value={timeLimit}
            onChange={(e) => {
              setSavedNotice(false);
              e.currentTarget.setCustomValidity("");
              setTimeLimit(e.target.value);
            }}
            onInvalid={(e) => {
              e.currentTarget.setCustomValidity(
                t("Enter a duration from 10 seconds to 60 minutes."),
              );
            }}
          />
          <small>
            {t(
              "A turn that runs longer is stopped and kept as interrupted. Applies to new requests; 10 seconds–60 minutes.",
            )}
          </small>
        </label>
        {error && (
          <p role="alert" className="form-error">
            {t(error)}
          </p>
        )}
      </div>
      <div className="form-footer">
        {savedNotice && <span className="cap-success">{t("Saved")}</span>}
        {cancelLabel === "Cancel" && (
          <button type="button" className="secondary-button" onClick={onDone}>
            {t(cancelLabel)}
          </button>
        )}
        <button className="primary-button" disabled={busy}>
          {busy && <LoaderCircle size={16} className="spinner" />}
          {t("Save changes")}
        </button>
      </div>
    </form>
  );
}
function ExecutionSettingsContent(props: ExecutionSettingsProps) {
  const { t } = useI18n();
  const [manual, setManual] = useState(props.initialTab === "runtime");
  const [section, setSection] = useState<string>(() =>
    props.initialTab === "connections" ? "connections" : "harnesses",
  );
  const scope = props.scope ?? "team";
  const teamScope = scope === "team";
  const teamName =
    props.workspace.teams.find((team) => team.id === props.teamId)?.name ?? "";
  const host = props.workspace.executions?.[props.teamId]?.host;
  const settings = props.workspace.executions?.[props.teamId]?.settings;
  const hasHostPane = teamScope && Boolean(host || settings);

  if (manual) {
    return (
      <ManualExecutionSettings
        {...props}
        onClose={() =>
          props.initialTab === "runtime" ? props.onClose() : setManual(false)
        }
        onConfigureModels={() => {
          setSection("connections");
          setManual(false);
        }}
      />
    );
  }

  const groups = [
    {
      label: "Capabilities and model pool",
      options: [
        ["connections", "Models and connections"],
        ["harnesses", "Harness"],
        ["mcp", "MCP tools"],
        ["skills", "Text skills"],
      ] as const,
    },
    {
      label: "Team behavior",
      options: [
        ["preferences", "Team preferences"] as const,
        ...(hasHostPane
          ? ([["host", "Host models and runtime"]] as const)
          : []),
      ],
    },
  ];
  const activeCapTab = capabilityTabs.find(([key]) => key === section)?.[0];

  return (
    <Modal
      open={props.open}
      onOpenChange={(value) => !value && props.onClose()}
      title={
        teamScope
          ? t("Team capabilities for {name}", { name: teamName })
          : t("Global capabilities")
      }
      className="workspace-settings team-capabilities-settings"
    >
      <Tabs.Root
        value={section}
        onValueChange={setSection}
        orientation="vertical"
        className="workspace-settings-body"
      >
        <aside className="settings-navigation">
          <Tabs.List
            className="settings-tabs"
            aria-label={t("Team capabilities")}
          >
            {groups.map((group) => (
              <div key={group.label} className="settings-group">
                <h3>{t(group.label)}</h3>
                {group.options.map(([key, label]) => (
                  <Tabs.Trigger key={key} value={key}>
                    <span>{t(label)}</span>
                  </Tabs.Trigger>
                ))}
              </div>
            ))}
          </Tabs.List>
        </aside>
        <div className="settings-content">
          {hasHostPane && (
            <Tabs.Content value="host" className="settings-pane">
              <div className="execution-settings-pane settings-scroll">
                <div className="settings-section-intro">
                  <h3>{t("Host models and runtime")}</h3>
                  <p>
                    {t(
                      "Choose Host's default model and control workspace execution limits.",
                    )}
                  </p>
                </div>
                {host && (
                  <HostModelSettings
                    key={host.branchId}
                    teamId={props.teamId}
                    host={host}
                    onConfigureModels={() => setSection("connections")}
                  />
                )}
                <TeamRuntimeForm
                  teamId={props.teamId}
                  workspace={props.workspace}
                  onDone={props.onClose}
                  cancelLabel="Inline"
                />
                <div className="team-advanced-link">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setManual(true)}
                  >
                    {t("Advanced settings →")}
                  </button>
                </div>
              </div>
            </Tabs.Content>
          )}
          <section
            hidden={!activeCapTab}
            role={activeCapTab ? "tabpanel" : undefined}
            aria-label={t("Team capabilities")}
          >
            <CapabilitySettings
              embedded
              open
              scope={scope}
              teamId={props.teamId}
              workspace={props.workspace}
              activeTab={activeCapTab}
              onClose={props.onClose}
            />
          </section>
        </div>
      </Tabs.Root>
    </Modal>
  );
}
export function ManualExecutionSettings({
  open,
  embedded = false,
  onClose,
  teamId,
  workspace,
  onConfigureModels,
}: {
  open: boolean;
  onClose: () => void;
  teamId: string;
  workspace: Workspace;
  onConfigureModels: () => void;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const tabId = useId();
  const [tab, setTab] = useState<"settings" | "device" | "resources">(
    "settings",
  );
  const host = workspace.executions?.[teamId]?.host;
  const settings = workspace.executions?.[teamId]?.settings;
  const manualResources =
    workspace.service?.manualResourceConfiguration === true;
  const tabs = [
    { value: "settings", label: "Runtime" },
    { value: "device", label: "Device resources" },
    ...(manualResources
      ? [{ value: "resources", label: "Resources and allocation" } as const]
      : []),
  ] as const;
  const selectedTab =
    !manualResources && tab === "resources" ? "settings" : tab;
  const tabProps = (value: typeof selectedTab) => ({
    id: `${tabId}-${value}-panel`,
    "aria-labelledby": `${tabId}-${value}-tab`,
    role: "tabpanel" as const,
  });
  useEffect(() => {
    if (open) setTab("settings");
  }, [open, teamId]);
  const body = (
    <>
      <div
        className="modal-tabs execution-modal-tabs"
        role="tablist"
        aria-label={t("Advanced settings")}
        onKeyDown={(event) => {
          const index = tabs.findIndex(({ value }) => value === selectedTab);
          const next =
            event.key === "ArrowRight"
              ? (index + 1) % tabs.length
              : event.key === "ArrowLeft"
                ? (index + tabs.length - 1) % tabs.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          setTab(tabs[next].value);
          event.currentTarget
            .querySelectorAll<HTMLButtonElement>("[role=tab]")
            [next]?.focus();
        }}
      >
        {tabs.map(({ value, label }) => (
          <button
            key={value}
            id={`${tabId}-${value}-tab`}
            type="button"
            role="tab"
            aria-selected={selectedTab === value}
            aria-controls={`${tabId}-${value}-panel`}
            tabIndex={selectedTab === value ? 0 : -1}
            className={selectedTab === value ? "active" : ""}
            onClick={() => setTab(value)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      {selectedTab === "resources" && (
        <div {...tabProps("resources")} className="execution-allocation-pane">
          <Suspense fallback={<p role="status">{t("Loading…")}</p>}>
            <AllocationSettings teamId={teamId} workspace={workspace} />
          </Suspense>
        </div>
      )}
      {selectedTab === "device" && (
        <div {...tabProps("device")} className="device-profile-pane">
          <DeviceResourceSettings />
        </div>
      )}
      {selectedTab === "settings" && (
        <div {...tabProps("settings")} className="execution-settings-pane">
          {host && (
            <HostModelSettings
              key={host.branchId}
              teamId={teamId}
              host={host}
              onConfigureModels={onConfigureModels}
            />
          )}
          {settings && (
            <TeamRuntimeForm
              teamId={teamId}
              workspace={workspace}
              onDone={onClose}
            />
          )}
        </div>
      )}
    </>
  );
  if (embedded)
    return (
      <section className="execution-modal embedded-settings">{body}</section>
    );
  return (
    <Modal
      open={open}
      onOpenChange={(value) => !value && onClose()}
      title={t("Advanced settings")}
      className="execution-modal"
    >
      {body}
    </Modal>
  );
}

export function ExecutionActivity({
  pendingWork = [],
  onAdjust,
  workspace,
  teamId,
  chatId,
  onSettings,
}: {
  workspace: Workspace;
  teamId: string;
  chatId?: string;
  onSettings: () => void;
  pendingWork?: string[];
  onAdjust?: (work: { id: string; revision: number }) => void;
}) {
  const { t } = useI18n();
  const reduced = useReducedEffects();
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [expanded, setExpanded] = useState(false);
  const execution = workspace.executions?.[teamId];
  const runs =
    execution?.runs.filter((r) => !chatId || r.conversationId === chatId) ?? [];
  const latest = runs.at(-1);
  const run =
    latest && ["active", "paused", "failed"].includes(latest.state)
      ? latest
      : undefined;
  const works = execution?.works.filter((w) => w.runId === run?.id) ?? [];
  const active = works.filter((w) =>
    ["queued", "running", "stopping"].includes(w.status),
  );
  const waiting = works.filter((w) => w.status === "waiting");
  const dependencies = new Map(execution?.works.map((work) => [work.id, work]));
  const awaitingPrerequisites =
    active.length > 0 &&
    active.every(
      (work) =>
        work.status === "queued" &&
        work.dependsOn.some((id) => {
          const dependency = dependencies.get(id);
          return (
            dependency &&
            !["accepted", "self_checked"].includes(dependency.status)
          );
        }),
    );
  const issue =
    works.find((w) =>
      ["failed", "rejected", "recovery_required"].includes(w.status),
    ) ??
    (!active.length
      ? works.find((w) => w.status === "interrupted")
      : undefined);
  const action = async (path: string, body: unknown = {}) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await product.command(`/teams/${teamId}/${path}`, body);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const status =
    issue?.status === "recovery_required" || issue?.status === "interrupted"
      ? issue.status
      : run?.state === "paused"
        ? "Paused"
        : active.some((w) => w.status === "stopping")
          ? "Stopping…"
          : active.some((w) => pendingWork.includes(w.id))
            ? "Waiting for approval"
            : active.length
              ? active.every((work) => work.status === "queued")
                ? awaitingPrerequisites
                  ? "Waiting for prerequisite work"
                  : "Queued for execution"
                : "Working"
              : issue
                ? "Needs attention"
                : waiting.some((work) => work.continuation?.interfaceConflict)
                  ? "Waiting for interface resolution"
                  : waiting.length
                    ? "Waiting for teammate replies"
                    : "";
  return (
    <AnimatePresence initial={false}>
      {status && run && (
        <motion.div
          key={run.id}
          className={`execution-activity ${issue ? "has-error" : ""}`}
          initial={reduced ? false : { height: 0, opacity: 0, y: 8 }}
          animate={{ height: "auto", opacity: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { height: 0, opacity: 0, y: 4 }}
          transition={{ duration: reduced ? 0 : 0.2, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <div className="execution-status-row">
            <button
              className="execution-status"
              type="button"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
            >
              {issue ? (
                <AlertCircle size={15} />
              ) : active.length ? (
                <span className="activity-pulse" />
              ) : (
                <Pause size={15} />
              )}
              <span>{t(status)}</span>
              {active.length > 1 && (
                <span className="activity-count">{active.length}</span>
              )}
              <ChevronDown size={13} />
            </button>
            <div className="execution-actions">
              {onAdjust &&
                run.hostOnly &&
                active.length === 1 &&
                active[0].status === "running" && (
                  <button
                    type="button"
                    disabled={busy}
                    title={t(
                      "Stop the current turn and continue with your draft. Saved edits are kept.",
                    )}
                    onClick={() => onAdjust(active[0])}
                  >
                    {t("Adjust task")}
                  </button>
                )}
              {active.length > 0 && (
                <button
                  disabled={busy}
                  onClick={() => void action(`runs/${run.id}/pause`)}
                >
                  <Pause size={14} />
                  {t("Pause")}
                </button>
              )}
              {run.state === "paused" && (
                <button
                  disabled={busy}
                  onClick={() => void action(`runs/${run.id}/resume`)}
                >
                  <Play size={14} />
                  {t("Continue")}
                </button>
              )}
              {issue && run.state !== "paused" && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void action(`works/${issue.id}/retry`, {
                      expectedRevision: issue.revision,
                    })
                  }
                >
                  <RotateCcw size={14} />
                  {t("Retry")}
                </button>
              )}
            </div>
          </div>
          <AnimatePresence initial={false}>
            {expanded && (
              <motion.div
                className="execution-expanded"
                initial={reduced ? false : { height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: reduced ? 0 : 0.16 }}
              >
                {works.map((w) => (
                  <div key={w.id}>
                    <span>{w.title}</span>
                    <small>{t(w.status)}</small>
                  </div>
                ))}
                {issue?.error && <p>{t(issue.error)}</p>}
                <button onClick={onSettings}>
                  <Settings2 size={14} />
                  {t("Team capabilities")}
                </button>
              </motion.div>
            )}
          </AnimatePresence>
          {error && (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
