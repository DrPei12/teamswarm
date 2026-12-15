import { useSelectionTrack } from "../../design-system/useSelectionTrack";
import { SelectionLens } from "../../design-system/Effects";
import type { Chat, Team } from "@team/contracts/product";
import { ArchivedSettings } from "./ArchivedSettings";
import {
  contextWindowPresetIds,
  type ContextWindowPlan,
  type ContextWindowPreset,
} from "@team/contracts/context-window";
import { product } from "../../services/service";
import { useRef, useState } from "react";
import { Popover, Tabs } from "radix-ui";
import {
  Check,
  Settings2,
  Palette,
  Archive,
  Cable,
  Blocks,
  Network,
  BookOpen,
  SlidersHorizontal,
  ChevronDown,
  FolderOpen,
  Monitor,
  Moon,
  RefreshCw,
  Search,
  Sun,
  Type,
} from "lucide-react";
import type { Workspace } from "../../state/store";
import { useI18n, type Language } from "../../i18n/i18n";
import { Modal } from "../../shared/ui";
import { CapabilitySettings, capabilityTabs } from "./CapabilitySettings";
import { DeviceResourceSettings } from "./DeviceResourceSettings";
import { ResourceReleaseSetting } from "../services/RunningServices";
import { FieldSelect } from "../../design-system/components/FieldSelect";
import {
  bundled,
  defaults,
  fontLabel,
  fontSizes,
  importFont,
  installedFonts,
  palettes,
  darkPresets,
  textRoles,
  useAppearance,
  type TextRole,
} from "./appearance";

const labels = {
  ui: "Interface",
  content: "Conversation text",
  code: "Code and plain text",
};
const defaultNames = {
  ui: "Default · Inter",
  content: "Default text pairing",
  code: "Default · Monospace",
};

function FontPicker({
  role,
  value,
  imports,
  families,
  scan,
  scanning,
  change,
  add,
}: {
  role: TextRole;
  value: string;
  imports: Record<string, string>;
  families: string[] | null;
  scan: () => Promise<void>;
  scanning: boolean;
  change: (value: string) => void;
  add: (id: string, name: string) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false),
    [filter, setFilter] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    search = useRef<HTMLInputElement>(null);
  const query = filter.trim().toLocaleLowerCase();
  const groups = [
    {
      name: "Bundled fonts",
      items: [
        ["", t(defaultNames[role])],
        ...Object.entries(bundled)
          .filter(([key]) => role !== "ui" || key !== "inter")
          .map(([key, f]) => [key, f.name]),
      ],
    },
    {
      name: "Imported fonts",
      items: Object.entries(imports).map(([id, name]) => ["file:" + id, name]),
    },
    {
      name: "Installed fonts",
      items: (
        families ?? (value.startsWith("local:") ? [value.slice(6)] : [])
      ).map((name) => ["local:" + name, name]),
    },
  ]
    .map((group) => ({
      ...group,
      items: group.items.filter(([, name]) =>
        name.toLocaleLowerCase().includes(query),
      ),
    }))
    .filter((group) => group.items.length);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setFilter("");
          setError("");
        }
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="appearance-font-trigger"
          aria-label={t("{section} font", { section: t(labels[role]) })}
        >
          <span>{fontLabel(value, imports) || t(defaultNames[role])}</span>
          <ChevronDown size={15} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="appearance-font-menu"
          sideOffset={5}
          align="end"
          collisionPadding={12}
          aria-label={t("Choose font")}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            search.current?.focus();
          }}
        >
          <label className="appearance-search">
            <Search size={15} />
            <input
              type="search"
              ref={search}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={t("Search fonts")}
              placeholder={t("Search fonts")}
            />
          </label>
          <div className="appearance-font-list">
            {groups.map((group) => (
              <div key={group.name}>
                <p>{t(group.name)}</p>
                {group.items.map(([id, name]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={value === id}
                    onClick={() => {
                      change(id);
                      setOpen(false);
                    }}
                  >
                    <span>{name}</span>
                    {value === id && <Check size={15} />}
                  </button>
                ))}
              </div>
            ))}
            {!groups.length && <p role="status">{t("No matching fonts")}</p>}
          </div>
          <div className="appearance-font-tools">
            <button
              type="button"
              disabled={scanning || busy}
              onClick={async () => {
                setError("");
                try {
                  await scan();
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              <RefreshCw size={14} />
              {t(
                scanning
                  ? "Reading fonts…"
                  : families
                    ? "Refresh installed fonts"
                    : "Find installed fonts",
              )}
            </button>
            <button
              type="button"
              disabled={busy || scanning}
              onClick={() => file.current?.click()}
            >
              <FolderOpen size={14} />
              {t(busy ? "Importing…" : "Import font file")}
            </button>
            <input
              ref={file}
              type="file"
              aria-label={t("Import font file")}
              accept=".ttf,.otf,.woff,.woff2"
              hidden
              onChange={async (e) => {
                const selected = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (!selected) return;
                setBusy(true);
                setError("");
                try {
                  const face = await importFont(selected);
                  add(face.id, face.name);
                  setOpen(false);
                } catch (e) {
                  setError(
                    (e as Error).message ===
                      "Choose a TTF, OTF, WOFF or WOFF2 font up to 32 MB."
                      ? (e as Error).message
                      : "Font import failed. Check the file and try again.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            />
          </div>
          {families && (
            <p className="appearance-font-count" role="status">
              {t("{count} installed font families", { count: families.length })}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function WorkspaceSettings({
  workspace,
  nextWindow,
  appearance,
  close,
  update,
  teamId,
  initialPage = "general",
  busy = false,
  onRestoreTeam,
  onDeleteTeam,
  onRestoreChat,
  onOpenArchivedChat,
  onDeleteChat,
}: {
  workspace: Workspace;
  initialPage?: string;
  teamId: string;
  nextWindow?: ContextWindowPlan;
  appearance: ReturnType<typeof useAppearance>;
  close: () => void;
  update: (change: (old: Workspace) => Workspace) => boolean;
  busy?: boolean;
  onRestoreTeam?: (team: Team) => Promise<void> | void;
  onDeleteTeam?: (team: Team) => void;
  onRestoreChat?: (chat: Chat) => void;
  onOpenArchivedChat?: (chat: Chat) => void;
  onDeleteChat?: (chat: Chat) => void;
}) {
  const { t } = useI18n();
  const { value, save, error } = appearance;
  const track = useSelectionTrack();
  const [page, setPage] = useState(() =>
    initialPage.startsWith("team:")
      ? `global:${initialPage.slice(5)}`
      : initialPage,
  );
  const [filter, setFilter] = useState("");
  const archivedCount =
    workspace.teams.filter((item) => item.archived && !item.independent)
      .length +
    workspace.chats.filter((item) => item.archived && item.kind !== "side")
      .length;
  const groups = [
    {
      label: "Preferences",
      options: [
        ["general", "General"],
        ["appearance", "Appearance"],
        ["archived", "Archived"],
      ],
    },
    {
      label: "Capabilities and model pool",
      options: [
        ["global:connections", "Models and connections"],
        ["global:harnesses", "Harness"],
        ["global:mcp", "MCP tools"],
        ["global:skills", "Text skills"],
        ["global:preferences", "Default team preferences"],
      ],
    },
    { label: "This computer", options: [["runtime", "Runtime and device"]] },
  ];
  const navIcons: Record<string, typeof Monitor> = {
    general: Settings2,
    appearance: Palette,
    archived: Archive,
    "global:connections": Cable,
    "global:harnesses": Blocks,
    "global:mcp": Network,
    "global:skills": BookOpen,
    "global:preferences": SlidersHorizontal,
    runtime: Monitor,
  };
  const query = filter.trim().toLocaleLowerCase();
  const visibleGroups = groups
    .map((group) => ({
      ...group,
      options: group.options.filter(
        ([, label]) =>
          !query ||
          [t(group.label), t(label), label]
            .join(" ")
            .toLocaleLowerCase()
            .includes(query),
      ),
    }))
    .filter((group) => group.options.length);
  const initial = useRef({
    name: workspace.name,
    language: workspace.language,
  });
  const [language, setLanguage] = useState<Language>(workspace.language);
  const [sendKey, setSendKey] = useState(workspace.sendKey ?? "enter");
  const [windowChoice, setWindowChoice] = useState<ContextWindowPreset | null>(
    null,
  );
  const savedWindow = workspace.contextWindowPreset ?? "auto";
  const changedWindow = windowChoice !== null && windowChoice !== savedWindow;
  const [savingWindow, setSavingWindow] = useState(false),
    [windowError, setWindowError] = useState("");
  const [families, setFamilies] = useState<string[] | null>(null),
    [scanning, setScanning] = useState(false);
  const scan = async () => {
    setScanning(true);
    try {
      setFamilies(await installedFonts());
    } catch (e) {
      throw new Error(
        (e as Error).name === "NotAllowedError"
          ? "Font access was denied. Try again or import a font file."
          : "Could not list installed fonts. Try again or import a font file.",
      );
    } finally {
      setScanning(false);
    }
  };
  const changeStyle = (
    role: TextRole,
    patch: Partial<typeof value.styles.ui>,
  ) =>
    save((current) => ({
      ...current,
      styles: {
        ...current.styles,
        [role]: { ...current.styles[role], ...patch },
      },
    }));
  return (
    <Modal
      open
      onOpenChange={(next) => {
        if (!next && !savingWindow) close();
      }}
      title={t("Settings")}
      className="workspace-settings"
    >
      <Tabs.Root
        value={page}
        onValueChange={setPage}
        orientation="vertical"
        className="workspace-settings-body"
      >
        <aside className="settings-navigation">
          <label className="settings-search">
            <Search size={15} />
            <input
              aria-label={t("Search settings")}
              placeholder={t("Search settings")}
              onKeyDown={(event) => {
                if (
                  event.nativeEvent.isComposing ||
                  event.altKey ||
                  event.ctrlKey ||
                  event.metaKey
                )
                  return;
                if (event.key === "ArrowDown" || event.key === "Enter") {
                  const first = event.currentTarget
                    .closest("aside")
                    ?.querySelector<HTMLButtonElement>('[role="tab"]');
                  if (first) {
                    event.preventDefault();
                    first.focus();
                    if (event.key === "Enter") first.click();
                  }
                }
              }}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          {visibleGroups.length ? (
            <Tabs.List className="settings-tabs" aria-label={t("Settings")}>
              {visibleGroups.map((group) => {
                const headingId = "settings-category-" + group.options[0][0];
                return (
                  <div
                    className="settings-nav-group"
                    key={group.label}
                    role="presentation"
                  >
                    <h3 id={headingId} aria-hidden="true">
                      {t(group.label)}
                    </h3>
                    {group.options.map(([key, label]) => {
                      const Glyph = navIcons[key];
                      return (
                        <Tabs.Trigger
                          key={key}
                          value={key}
                          aria-describedby={headingId}
                        >
                          <Glyph size={15} aria-hidden="true" />
                          <span>{t(label)}</span>
                          {key === "archived" && archivedCount > 0 && (
                            <span className="settings-tab-badge">
                              {archivedCount}
                            </span>
                          )}
                        </Tabs.Trigger>
                      );
                    })}
                  </div>
                );
              })}
            </Tabs.List>
          ) : (
            <p className="settings-search-empty" role="status">
              {t("No results for “{query}”", { query: filter.trim() })}
            </p>
          )}
        </aside>
        <div className="settings-content">
          <Tabs.Content value="general" forceMount className="settings-pane">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (savingWindow) return;
                const name = String(
                  new FormData(e.currentTarget).get("name") || "",
                ).trim();
                setSavingWindow(true);
                setWindowError("");
                try {
                  await product.saveGeneralSettings({
                    ...(name && name !== initial.current.name ? { name } : {}),
                    ...(language !== initial.current.language
                      ? { language }
                      : {}),
                    ...(changedWindow
                      ? { contextWindowPreset: windowChoice }
                      : {}),
                    ...(sendKey !== (workspace.sendKey ?? "enter")
                      ? { sendKey }
                      : {}),
                  });
                  close();
                } catch {
                  setWindowError(t("Could not save settings. Try again."));
                } finally {
                  setSavingWindow(false);
                }
              }}
            >
              <div className="form-body settings-general-body">
                <div className="settings-section-intro">
                  <h3>{t("General")}</h3>
                  <p>
                    {t(
                      "Workspace identity, composer behavior, and default context budget.",
                    )}
                  </p>
                </div>
                <div className="settings-group-card">
                  <label className="settings-kv-row">
                    <span className="settings-kv-meta">
                      <strong>{t("Workspace name")}</strong>
                      <small>
                        {t("Displayed in the sidebar and window title.")}
                      </small>
                    </span>
                    <span className="settings-kv-control">
                      <input
                        name="name"
                        defaultValue={initial.current.name}
                        disabled={savingWindow}
                        required
                        maxLength={60}
                      />
                    </span>
                  </label>
                  <label className="settings-kv-row">
                    <span className="settings-kv-meta">
                      <strong>{t("Language")}</strong>
                      <small>{t("Interface display language.")}</small>
                    </span>
                    <span className="settings-kv-control">
                      <FieldSelect
                        name="language"
                        value={language}
                        disabled={savingWindow}
                        onValueChange={(v) => setLanguage(v as Language)}
                      >
                        <option value="en">English</option>
                        <option value="zh-CN">简体中文</option>
                      </FieldSelect>
                    </span>
                  </label>
                  <label className="settings-kv-row">
                    <span className="settings-kv-meta">
                      <strong>{t("Send messages with")}</strong>
                      <small>
                        {t("Choose keyboard shortcut to submit prompts.")}
                      </small>
                    </span>
                    <span className="settings-kv-control">
                      <FieldSelect
                        aria-label={t("Send messages with")}
                        value={sendKey}
                        disabled={savingWindow}
                        onValueChange={(value) =>
                          setSendKey(
                            value === "mod-enter" ? "mod-enter" : "enter",
                          )
                        }
                      >
                        <option value="enter">Enter</option>
                        <option value="mod-enter">Ctrl / ⌘ + Enter</option>
                      </FieldSelect>
                    </span>
                  </label>
                </div>
                <div className="settings-group-card">
                  <label className="settings-kv-row context-preset-field">
                    <span className="settings-kv-meta">
                      <strong>{t("Context window")}</strong>
                      <small>
                        {t(
                          "Applies to new Host and member turns. Space is reserved for context compaction.",
                        )}
                      </small>
                      {nextWindow && !changedWindow && (
                        <small>
                          {t(
                            nextWindow.source === "estimate"
                              ? "Estimated for Host: {raw} tokens before reserve, {usable} available."
                              : "Host: {raw} tokens before reserve, {usable} available.",
                            {
                              raw: nextWindow.rawTokens.toLocaleString(),
                              usable: nextWindow.usableTokens.toLocaleString(),
                            },
                          )}
                        </small>
                      )}
                    </span>
                    <span className="settings-kv-control">
                      <FieldSelect
                        name="context-window-preset"
                        aria-label={t("Context window preset")}
                        value={windowChoice ?? savedWindow}
                        disabled={savingWindow}
                        onValueChange={(id) => {
                          setWindowChoice(id as ContextWindowPreset);
                          setWindowError("");
                        }}
                      >
                        {contextWindowPresetIds.map((id) => (
                          <option key={id} value={id}>
                            {id === "auto"
                              ? t("Automatic (by model)")
                              : id.toUpperCase()}
                          </option>
                        ))}
                      </FieldSelect>
                    </span>
                  </label>
                </div>
                {workspace.service && (
                  <div className="settings-group-card">
                    <div className="settings-kv-row">
                      <span className="settings-kv-meta">
                        <strong>{t("Application version")}</strong>
                        <small>
                          {t("Local workspace service and desktop build.")}
                        </small>
                      </span>
                      <span className="settings-kv-control settings-kv-static">
                        <code>
                          {workspace.service.version}
                          {workspace.service.build?.commit
                            ? ` (${workspace.service.build.commit.slice(0, 8)})`
                            : ""}
                        </code>
                      </span>
                    </div>
                  </div>
                )}
                {windowError && (
                  <p className="form-error" role="alert">
                    {windowError}
                  </p>
                )}
              </div>
              <div className="form-footer">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={savingWindow}
                  onClick={close}
                >
                  {t("Cancel")}
                </button>
                <button className="primary-button" disabled={savingWindow}>
                  {t("Save changes")}
                </button>
              </div>
            </form>
          </Tabs.Content>
          <Tabs.Content
            value="appearance"
            className="settings-pane appearance-pane"
          >
            <div className="appearance-scroll">
              <section aria-labelledby="appearance-style">
                <h3 id="appearance-style">{t("Visual style")}</h3>
                <div className="appearance-card">
                  <div className="appearance-row">
                    <strong>{t("Mode")}</strong>
                    <div
                      {...track}
                      className="appearance-modes"
                      data-glass-host
                      role="group"
                      aria-label={t("Mode")}
                    >
                      <SelectionLens value={workspace.theme} />
                      {(["system", "light", "dark"] as const).map((mode) => {
                        const Icon =
                          mode === "system"
                            ? Monitor
                            : mode === "light"
                              ? Sun
                              : Moon;
                        return (
                          <button
                            data-glass-option
                            key={mode}
                            type="button"
                            aria-pressed={workspace.theme === mode}
                            onClick={() =>
                              update((old) => ({ ...old, theme: mode }))
                            }
                          >
                            {workspace.theme === mode && (
                              <span
                                className="mode-highlight"
                                data-glass-highlight
                                aria-hidden="true"
                              />
                            )}
                            <span className="mode-label">
                              {" "}
                              <Icon size={15} />
                              {t(mode.charAt(0).toUpperCase() + mode.slice(1))}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="appearance-palette">
                    <strong>{t("Light background")}</strong>
                    <div
                      className="appearance-swatches"
                      role="group"
                      aria-label={t("Light background")}
                    >
                      {palettes.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={value.palette === c.id}
                          onClick={() =>
                            save((current) => ({ ...current, palette: c.id }))
                          }
                        >
                          <i
                            aria-hidden="true"
                            style={{ background: c.background }}
                          >
                            {value.palette === c.id && <Check size={13} />}
                          </i>
                          {t(c.name)}
                        </button>
                      ))}
                    </div>
                    <small className="dark-palette-note">
                      {t("This background is used in light mode.")}
                    </small>
                  </div>
                  <div className="appearance-palette">
                    <strong>{t("Dark surface")}</strong>
                    <div
                      className="appearance-swatches"
                      data-palette="dark"
                      role="group"
                      aria-label={t("Dark surface")}
                    >
                      {darkPresets.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          aria-pressed={value.darkPreset === c.id}
                          onClick={() =>
                            save((current) => ({
                              ...current,
                              darkPreset: c.id,
                            }))
                          }
                        >
                          <i
                            aria-hidden="true"
                            style={{ background: c.background }}
                          >
                            {value.darkPreset === c.id && <Check size={13} />}
                          </i>
                          {t(c.name)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="appearance-row">
                    <span>
                      <strong>{t("Density")}</strong>
                      <small className="appearance-row-hint">
                        {t(
                          "Compact Linear density or comfortable reading spacing.",
                        )}
                      </small>
                    </span>
                    <div
                      {...track}
                      className="appearance-modes"
                      data-glass-host
                      role="group"
                      aria-label={t("Density")}
                    >
                      <SelectionLens value={value.density} />
                      {(["compact", "comfortable"] as const).map((d) => (
                        <button
                          data-glass-option
                          key={d}
                          type="button"
                          aria-pressed={value.density === d}
                          onClick={() =>
                            save((current) => ({ ...current, density: d }))
                          }
                        >
                          {value.density === d && (
                            <span
                              className="mode-highlight"
                              data-glass-highlight
                              aria-hidden="true"
                            />
                          )}
                          <span className="mode-label">
                            {" "}
                            {t(d === "compact" ? "Compact" : "Comfortable")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="appearance-row">
                    <span>
                      <strong>{t("Reading width")}</strong>
                      <small className="appearance-row-hint">
                        {t(
                          "Standard 760px or Wide 960px for wide tables and diffs.",
                        )}
                      </small>
                    </span>
                    <div
                      {...track}
                      className="appearance-modes"
                      data-glass-host
                      role="group"
                      aria-label={t("Reading width")}
                    >
                      <SelectionLens value={value.readingWidth} />
                      {(["standard", "wide"] as const).map((w) => (
                        <button
                          data-glass-option
                          key={w}
                          type="button"
                          aria-pressed={value.readingWidth === w}
                          onClick={() =>
                            save((current) => ({ ...current, readingWidth: w }))
                          }
                        >
                          {value.readingWidth === w && (
                            <span
                              className="mode-highlight"
                              data-glass-highlight
                              aria-hidden="true"
                            />
                          )}
                          <span className="mode-label">
                            {" "}
                            {t(w === "standard" ? "Standard" : "Wide")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="appearance-row">
                    <span>
                      <strong>{t("Motion")}</strong>
                      <small className="appearance-row-hint">
                        {t(
                          "Reduce springs, transitions, and ambient animations.",
                        )}
                      </small>
                    </span>
                    <div
                      {...track}
                      className="appearance-modes"
                      data-glass-host
                      role="group"
                      aria-label={t("Motion")}
                    >
                      <SelectionLens value={value.motion} />
                      {(["standard", "reduced"] as const).map((m) => (
                        <button
                          data-glass-option
                          key={m}
                          type="button"
                          aria-pressed={value.motion === m}
                          onClick={() =>
                            save((current) => ({ ...current, motion: m }))
                          }
                        >
                          {value.motion === m && (
                            <span
                              className="mode-highlight"
                              data-glass-highlight
                              aria-hidden="true"
                            />
                          )}
                          <span className="mode-label">
                            {" "}
                            {t(m === "standard" ? "Standard" : "Reduced")}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>
              <section aria-labelledby="appearance-type">
                <h3 id="appearance-type">{t("Typography")}</h3>
                <div className="appearance-card appearance-type">
                  {textRoles.map((role) => {
                    const size = fontSizes[role];
                    return (
                      <div className="appearance-type-row" key={role}>
                        <strong>{t(labels[role])}</strong>
                        <FontPicker
                          role={role}
                          value={value.styles[role].font}
                          imports={value.imports}
                          families={families}
                          scanning={scanning}
                          scan={scan}
                          change={(font) => changeStyle(role, { font })}
                          add={(id, name) =>
                            save((current) => ({
                              ...current,
                              imports: { ...current.imports, [id]: name },
                              styles: {
                                ...current.styles,
                                [role]: {
                                  ...current.styles[role],
                                  font: "file:" + id,
                                },
                              },
                            }))
                          }
                        />
                        <FieldSelect
                          className="appearance-size"
                          aria-label={t("{section} size", {
                            section: t(labels[role]),
                          })}
                          value={String(value.styles[role].size)}
                          onValueChange={(v) =>
                            changeStyle(role, { size: Number(v) })
                          }
                        >
                          {Array.from(
                            { length: size.max - size.min + 1 },
                            (_, i) => size.min + i,
                          ).map((n) => (
                            <option key={n} value={String(n)}>
                              {n} px
                            </option>
                          ))}
                        </FieldSelect>
                      </div>
                    );
                  })}
                </div>
              </section>
              <section className="appearance-preview" aria-label={t("Preview")}>
                <div>
                  <Type size={15} />
                  {t("Preview")}
                </div>
                <p>{t("The first line of your next conversation.")}</p>
                <code>const team = "TeamSwarm";</code>
              </section>
              {error && (
                <p role="alert" className="form-error">
                  {t(error)}
                </p>
              )}
            </div>
            <div className="form-footer">
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  save((current) => ({
                    ...defaults(),
                    imports: current.imports,
                  }))
                }
              >
                {t("Restore defaults")}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={close}
              >
                {t("Done")}
              </button>
            </div>
          </Tabs.Content>
          <Tabs.Content value="archived" className="settings-pane">
            <ArchivedSettings
              workspace={workspace}
              busy={busy}
              onRestoreTeam={(item) => onRestoreTeam?.(item)}
              onDeleteTeam={(item) => onDeleteTeam?.(item)}
              onRestoreChat={(item) => onRestoreChat?.(item)}
              onOpenChat={(item) => onOpenArchivedChat?.(item)}
              onDeleteChat={(item) => onDeleteChat?.(item)}
              onDone={close}
            />
          </Tabs.Content>
          <Tabs.Content value="runtime" className="settings-pane">
            <div className="device-profile-pane settings-scroll">
              <div className="settings-section-intro">
                <h3>{t("Runtime and device")}</h3>
                <p>
                  {t(
                    "Resource limits and background execution lifecycle for this computer.",
                  )}
                </p>
              </div>
              <ResourceReleaseSetting />
              <DeviceResourceSettings />
            </div>
          </Tabs.Content>
          {(() => {
            const activeTab = capabilityTabs.find(
              ([key]) => page === `global:${key}`,
            )?.[0];
            return (
              <section
                hidden={!activeTab}
                role={activeTab ? "tabpanel" : undefined}
                aria-label={t("Global capabilities")}
              >
                <CapabilitySettings
                  embedded
                  open
                  scope="global"
                  teamId={teamId}
                  workspace={workspace}
                  activeTab={activeTab}
                  onClose={close}
                />
              </section>
            );
          })()}
        </div>
      </Tabs.Root>
    </Modal>
  );
}
