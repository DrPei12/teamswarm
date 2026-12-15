import { apiEffortPolicy } from "@team/contracts/model-effort";
import { resolveModelCapabilityProfile } from "@team/contracts/model-capabilities";
import { ContextIndicator } from "./ContextIndicator";
import {
  MemberPermissionPicker,
  currentMemberPreset,
} from "../members/MemberPermissionPicker";
import type { MemberPermissionPreset } from "@team/contracts/allocation";
import {
  hasPendingRuntimeConfiguration,
  hasPendingPermissionConfiguration,
} from "../execution/runtimeConfiguration";
import { isComposing } from "../../design-system/motion";
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useImperativeHandle,
} from "react";
import { Popover } from "radix-ui";
import {
  ChevronDown,
  Check,
  Plus,
  Puzzle,
  Sparkles,
  UserRound,
  Cpu,
  Settings2,
} from "lucide-react";
import type { Draft, RuntimeConfig, Team, Workspace } from "../../state/store";
import { defaultRuntime } from "../../state/store";
import { useI18n } from "../../i18n/i18n";
import { ICON_SCALE } from "../../shared/ui";
import { api, product } from "../../services/service";
import { ModelPicker } from "../models/ModelPicker";
import type {
  ExecutionConfig,
  GlobalSkillSummary,
} from "@team/contracts/runtime";
import { selectedModelChoice, type ModelChoice } from "../models/modelCatalog";
import { useModelCatalog } from "../models/useModelCatalog";
import { clipboardFiles } from "./AttachmentChip";
import {
  harnessId,
  supportedEfforts,
  effortChoiceLabel,
  useHarnessCatalog,
} from "../models/harnessCatalog";

export function RuntimeControls({
  team,
  executionConfig,
  runningConfig,
  config: runtimeConfig,
  showContext = true,
  host = false,
  showPermissions = true,
  disabled = false,
  running = false,
  onMemberPermissionPreset,
  onChange,
  onSettings,
}: {
  team: Team;
  executionConfig?: ExecutionConfig;
  runningConfig?: ExecutionConfig;
  config?: RuntimeConfig;
  showContext?: boolean;
  host?: boolean;
  showPermissions?: boolean;
  disabled?: boolean;
  running?: boolean;
  onMemberPermissionPreset?: (
    preset: MemberPermissionPreset,
  ) => Promise<unknown>;
  onChange: (
    config: RuntimeConfig,
    choice?: ModelChoice,
  ) => Promise<unknown> | void;
  onSettings: (tab?: "harnesses" | "connections" | "runtime") => void;
}) {
  const { t: tr } = useI18n();
  const config = runtimeConfig ?? team.runtime ?? defaultRuntime;
  const hasModel = !!config.model && config.model !== "Default model";
  const [edit, setEdit] = useState<string | null>(null);
  const activeMenu = useRef(edit);
  activeMenu.current = edit;
  const catalog = useModelCatalog(
    team.id,
    harnessId(config.harness),
    true,
    host,
  );
  const selected = executionConfig
    ? selectedModelChoice(catalog.models, executionConfig)
    : undefined;
  const policy = apiEffortPolicy(executionConfig);
  const capabilityProfile = executionConfig?.model
    ? resolveModelCapabilityProfile(executionConfig)
    : null;
  const efforts = policy
    ? policy.supported.map((reasoningEffort) => ({
        reasoningEffort,
        description: undefined,
      }))
    : executionConfig?.chatgptAccountId
      ? selected?.reasoningEfforts?.length
        ? selected.reasoningEfforts
        : (capabilityProfile?.supportedEfforts ?? []).map(
            (reasoningEffort) => ({
              reasoningEffort,
              description: undefined,
            }),
          )
      : executionConfig?.baseUrl || executionConfig?.credentialEnv
        ? (capabilityProfile?.supportedEfforts ?? []).map(
            (reasoningEffort) => ({
              reasoningEffort,
              description: undefined,
            }),
          )
        : supportedEfforts(catalog.inspection, config.model);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const harnessCatalog = useHarnessCatalog((error) =>
    setSaveError(error.message),
  );
  const { capabilities } = catalog;
  const savedHarnesses = capabilities?.version
    ? capabilities.enabledHarnesses
    : null;
  const harnesses = !capabilities
    ? []
    : savedHarnesses
      ? harnessCatalog.filter(({ id }) => savedHarnesses.includes(id))
      : harnessCatalog;
  const currentHarnessDisabled =
    savedHarnesses && !savedHarnesses.includes(harnessId(config.harness));
  async function select(next: RuntimeConfig, choice?: ModelChoice) {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      await onChange(next, choice);
      setEdit(null);
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const checking = catalog.loading;
  const error =
    saveError ||
    catalog.error ||
    (!executionConfig?.baseUrl && !executionConfig?.credentialEnv
      ? (catalog.inspection?.error ?? "")
      : "");
  return (
    <div className="runtime-controls">
      {(["harness", "model", "effort"] as const)
        .filter((key) => !host || key !== "harness")
        .map((key) =>
          key === "model" ? (
            <ModelPicker
              key="model"
              compact
              showSource={host}
              disabled={disabled || saving}
              value={config.model === "Default model" ? null : config.model}
              models={catalog.models}
              selectedKey={selected?.key}
              loading={checking}
              error={error}
              onRetry={catalog.retry}
              open={!disabled && edit === "model"}
              onConfigure={() => onSettings("connections")}
              onCloseAutoFocus={(event) => {
                if (activeMenu.current && activeMenu.current !== "model")
                  event.preventDefault();
              }}
              onOpenChange={(open) =>
                setEdit((current) =>
                  open ? "model" : current === "model" ? null : current,
                )
              }
              onChange={(model, choice) =>
                void select(
                  {
                    ...config,
                    model: model || "",
                    effort: "Default",
                  },
                  choice,
                )
              }
            />
          ) : (
            <Popover.Root
              key={key}
              open={!disabled && edit === key && (key !== "effort" || hasModel)}
              onOpenChange={(open) =>
                setEdit((current) =>
                  open ? key : current === key ? null : current,
                )
              }
            >
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className={`runtime-choice ${key === "effort" ? "effort-choice" : ""}`}
                  aria-label={tr(`Choose ${key}`)}
                  disabled={
                    disabled || saving || (key === "effort" && !hasModel)
                  }
                >
                  <span>
                    {key === "effort"
                      ? effortChoiceLabel(config[key], policy, tr)
                      : tr(config[key])}
                  </span>
                  <ChevronDown size={14 * ICON_SCALE} />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  className="runtime-popover"
                  side="top"
                  align="start"
                  sideOffset={12}
                  aria-label={tr(key === "harness" ? "Harness" : "Effort")}
                  onInteractOutside={(event) => {
                    if ((event.target as Element).closest?.(".runtime-choice"))
                      event.preventDefault();
                  }}
                  onCloseAutoFocus={(event) => {
                    if (activeMenu.current && activeMenu.current !== key)
                      event.preventDefault();
                  }}
                >
                  <div className="menu-heading">
                    {key === "harness" ? tr("Harness") : tr("Effort")}
                  </div>
                  {key === "harness" && <div className="separator" />}
                  {key === "harness" && saveError && (
                    <div className="menu-note" role="alert">
                      {tr(saveError)}
                    </div>
                  )}
                  {key === "harness" && !capabilities && (
                    <div
                      className="menu-note"
                      role={catalog.error ? "alert" : "status"}
                    >
                      {catalog.error
                        ? tr(catalog.error)
                        : tr("Loading harness options…")}
                      {catalog.error && (
                        <button
                          type="button"
                          className="model-picker-link"
                          onClick={catalog.retry}
                        >
                          {tr("Retry")}
                        </button>
                      )}
                    </div>
                  )}
                  {key === "harness" && currentHarnessDisabled && (
                    <div className="menu-note" role="status">
                      {tr("The current Harness is disabled for this team.")}
                    </div>
                  )}
                  {(key === "harness"
                    ? harnesses.map((h) => h.name)
                    : ["Default", ...efforts.map((e) => e.reasoningEffort)]
                  ).map((value) => (
                    <button
                      type="button"
                      className="menu-item"
                      key={value}
                      disabled={saving}
                      title={
                        key === "effort"
                          ? efforts.find((e) => e.reasoningEffort === value)
                              ?.description
                          : undefined
                      }
                      onClick={() => {
                        void select(
                          key === "harness"
                            ? {
                                ...config,
                                harness: value,
                                effort: "Default",
                              }
                            : {
                                ...config,
                                [key]: value,
                              },
                        );
                      }}
                    >
                      <span className="item-label">
                        {key === "effort"
                          ? effortChoiceLabel(value, policy, tr)
                          : tr(value)}
                      </span>
                      {(key === "harness"
                        ? harnessId(config.harness) === harnessId(value)
                        : config[key] === value) && (
                        <Check size={16 * ICON_SCALE} />
                      )}
                    </button>
                  ))}
                  <div className="separator" />
                  {key === "effort" &&
                    !policy &&
                    (error || (checking && !catalog.inspection)) && (
                      <div
                        className="menu-note"
                        role={error ? "alert" : "status"}
                      >
                        {error && !checking
                          ? tr(error)
                          : tr("Loading harness options…")}
                        {error && !checking && (
                          <button
                            type="button"
                            className="model-picker-link"
                            onClick={catalog.retry}
                          >
                            {tr("Retry")}
                          </button>
                        )}
                      </div>
                    )}
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      setEdit(null);
                      onSettings();
                    }}
                  >
                    <Settings2 size={14 * ICON_SCALE} />
                    {tr("Team capabilities")}
                  </button>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          ),
        )}
      {showPermissions && executionConfig && (
        <MemberPermissionPicker
          compact
          hostInlineOnly={!onMemberPermissionPreset}
          teamId={team.id}
          harness={executionConfig.harness}
          sharedModel={
            !!(executionConfig.baseUrl || executionConfig.chatgptAccountId)
          }
          value={currentMemberPreset(executionConfig)}
          disabled={disabled || saving}
          onChange={(preset) =>
            onMemberPermissionPreset
              ? onMemberPermissionPreset(preset as MemberPermissionPreset)
              : product.configureHostPermissionPreset(
                  team.id,
                  preset as MemberPermissionPreset,
                )
          }
          onAdvanced={() => onSettings("runtime")}
        />
      )}
      {showContext && <ContextIndicator usage={team.context} />}
      {running &&
        (hasPendingRuntimeConfiguration(executionConfig, runningConfig) ||
          (!!onMemberPermissionPreset &&
            hasPendingPermissionConfiguration(
              executionConfig,
              runningConfig,
            ))) && (
          <span className="runtime-pending" role="status">
            {tr("Applies next turn")}
          </span>
        )}
    </div>
  );
}

type Choice = {
  id: string;
  label: string;
  detail: string;
  kind: string;
  revision?: number;
  generation?: number;
};
export const ComposerInput = forwardRef<
  HTMLTextAreaElement,
  {
    value: string;
    references: NonNullable<Draft["references"]>;
    workspace: Workspace;
    team: Team;
    onChange: (change: Partial<Draft>) => void;
    onSend: () => void;
    onFiles: (files: File[]) => void;
    onCreateSkill: () => void;
    onPlugins: () => void;
  }
>(function ComposerInput(
  {
    value,
    references,
    workspace,
    team,
    onChange,
    onSend,
    onFiles,
    onCreateSkill,
    onPlugins,
  },
  ref,
) {
  const { t: tr } = useI18n();
  const input = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => input.current!);
  const [caret, setCaret] = useState(value.length);
  const [selected, setSelected] = useState<string>();
  const [dismissed, setDismissed] = useState(false);
  const fragment = value.slice(0, caret).match(/(?:^|\s)([@/])([^\s@/]*)$/);
  const prefix = fragment?.[1];
  const query = (fragment?.[2] || "").toLowerCase();
  const [authorized, setAuthorized] = useState<{
    teamId: string;
    skills: GlobalSkillSummary[];
  }>();
  const [skillError, setSkillError] = useState("");
  useEffect(() => {
    setAuthorized(undefined);
    setSkillError("");
    if (prefix !== "/") return;
    const abort = new AbortController();
    void api<GlobalSkillSummary[]>(
      `/teams/${encodeURIComponent(team.id)}/authorized-text-skills`,
      undefined,
      "GET",
      abort.signal,
    )
      .then((skills) => {
        if (!abort.signal.aborted) setAuthorized({ teamId: team.id, skills });
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) setSkillError(e.message);
      });
    return () => abort.abort();
  }, [prefix, team.id]);
  const [native, setNative] = useState<Choice[]>([]);
  const [catalogError, setCatalogError] = useState("");
  useEffect(() => {
    if (!prefix) return;
    let current = true;
    void api<{ skills: { id: string; name: string; description: string }[] }>(
      `/product/teams/${team.id}/tools`,
    )
      .then((result) => {
        if (current) {
          setNative(
            result.skills.map((s) => ({
              id: s.id,
              label: s.name,
              detail: s.description,
              kind: "native-skill",
            })),
          );
          setCatalogError("");
        }
      })
      .catch((e) => {
        if (current) setCatalogError(e.message);
      });
    return () => {
      current = false;
    };
  }, [!!prefix, team.id, team.runtime?.harness]);
  const candidates: Choice[] =
    prefix === "@"
      ? [
          {
            id: `host:${team.id}`,
            label: "Host",
            detail: team.name,
            kind: "member",
          },
          ...workspace.members
            .filter(
              (m) =>
                m.teamId === team.id &&
                !m.id.startsWith("host:") &&
                !m.removedAt,
            )
            .map((m) => ({
              id: m.id,
              label: m.name,
              detail: m.responsibility,
              kind: "member",
            })),
          ...workspace.plugins.map((p) => ({
            id: p.id,
            label: p.name,
            detail: p.description,
            kind: "plugin",
          })),
        ]
      : [
          ...(authorized?.teamId === team.id ? authorized.skills : []).map(
            ({ name, mount }) => ({
              id: mount.skillId,
              label: name,
              kind: "global-skill",
              revision: mount.revision,
              generation: mount.generation,
              detail: tr("Global text skill · revision {n}", {
                n: mount.revision,
              }),
            }),
          ),
          ...native,
          ...workspace.skills
            .filter((s) => s.teamId === team.id)
            .map((s) => ({
              id: s.id,
              label: s.name,
              detail: s.instructions,
              kind: "skill",
            })),
          ...workspace.plugins.map((p) => ({
            id: p.id,
            label: p.command,
            detail: p.name,
            kind: "plugin",
          })),
          {
            id: "create-skill",
            label: tr("Create skill"),
            detail: "",
            kind: "action",
          },
          {
            id: "plugins",
            label: tr("Manage plugins"),
            detail: "",
            kind: "action",
          },
        ];
  const choices = candidates.filter((c) =>
    `${c.label} ${c.detail}`.toLowerCase().includes(query),
  );
  const open =
    !!fragment && !dismissed && !/^\/btw(?:\s|$)/i.test(value.trimStart());
  const choiceKey = (choice: Choice) => `${choice.kind}:${choice.id}`;
  const selectedIndex = choices.findIndex(
    (choice) => choiceKey(choice) === selected,
  );
  const index = Math.max(0, selectedIndex);
  const defaultKey = choices[0] ? choiceKey(choices[0]) : undefined;
  useLayoutEffect(() => {
    if (!open) setSelected(undefined);
    else if (selectedIndex < 0 && defaultKey) setSelected(defaultKey);
  }, [open, selectedIndex, defaultKey]);
  useEffect(() => {
    setDismissed(false);
  }, [value]);
  useEffect(() => {
    if (!open) return;
    const option = document.getElementById(`command-${index}`);
    const list = option?.closest<HTMLElement>(".command-menu");
    if (!option || !list) return;
    const item = option.getBoundingClientRect(),
      bounds = list.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom)
      list.scrollTop += item.bottom - bounds.bottom;
  }, [index, open]);
  const pick = (choice: Choice) => {
    const start = caret - (fragment?.[2].length || 0) - 1;
    const insertion =
      choice.kind === "member"
        ? `@${choice.label} `
        : choice.kind === "plugin"
          ? `${prefix}${choice.label} `
          : "";
    const text = value.slice(0, start) + insertion + value.slice(caret);
    const change: Partial<Draft> = { text };
    if (choice.kind === "skill") change.skillId = choice.id;
    else if (choice.kind !== "action")
      change.references = [
        ...references.filter(
          (r) => r.id !== choice.id || r.kind !== choice.kind,
        ),
        {
          id: choice.id,
          kind: choice.kind,
          label: choice.label,
          ...(choice.kind === "global-skill"
            ? { revision: choice.revision, generation: choice.generation }
            : {}),
        },
      ];
    onChange(change);
    setDismissed(true);
    if (choice.id === "create-skill") onCreateSkill();
    else if (choice.id === "plugins") onPlugins();
    else
      requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true });
        input.current?.setSelectionRange(
          start + insertion.length,
          start + insertion.length,
        );
        setCaret(start + insertion.length);
      });
  };
  return (
    <>
      {open && (
        <div
          className="command-menu"
          role="listbox"
          id="composer-commands"
          aria-label={
            prefix === "@"
              ? tr("Members and plugins")
              : tr("Skills and commands")
          }
        >
          <div className="command-heading">
            {prefix === "@" ? tr("Members & plugins") : tr("Skills & commands")}
            <kbd>esc</kbd>
          </div>
          {skillError && prefix === "/" && (
            <div className="menu-note" role="status">
              {tr(skillError)}
            </div>
          )}
          {catalogError && (
            <div className="menu-note" role="status">
              {tr(catalogError)}
            </div>
          )}
          {choices.length ? (
            choices.map((c, i) => (
              <button
                type="button"
                role="option"
                aria-selected={i === index}
                id={`command-${i}`}
                key={choiceKey(c)}
                className={`command-option ${i === index ? "selected" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(c)}
                onPointerMove={(e) => {
                  if (e.pointerType !== "touch" && (e.movementX || e.movementY))
                    setSelected(choiceKey(c));
                }}
              >
                <span className="command-symbol">
                  {c.kind === "member" ? (
                    <UserRound size={16 * ICON_SCALE} />
                  ) : c.kind === "skill" || c.kind === "global-skill" ? (
                    <Sparkles size={16 * ICON_SCALE} />
                  ) : c.kind === "plugin" ? (
                    <Puzzle size={16 * ICON_SCALE} />
                  ) : (
                    <Plus size={16 * ICON_SCALE} />
                  )}
                </span>
                <span>
                  <strong>{c.label}</strong>
                  {c.detail && <small>{c.detail}</small>}
                </span>
                {i === index && <kbd>↵</kbd>}
              </button>
            ))
          ) : (
            <div className="menu-empty">{tr("No results")}</div>
          )}
        </div>
      )}
      <textarea
        ref={input}
        aria-label={tr("Message")}
        aria-haspopup="listbox"
        aria-autocomplete="list"
        aria-controls={open ? "composer-commands" : undefined}
        aria-activedescendant={
          open && choices[index] ? `command-${index}` : undefined
        }
        placeholder={tr("Talk to Host…")}
        rows={2}
        value={value}
        onClick={(e) => setCaret(e.currentTarget.selectionStart)}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onChange={(e) => {
          setCaret(e.target.selectionStart);
          onChange({ text: e.target.value });
        }}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (open) {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setDismissed(true);
              return;
            }
            if (["ArrowDown", "ArrowUp"].includes(e.key) && choices.length) {
              e.preventDefault();
              const next =
                (index + (e.key === "ArrowDown" ? 1 : -1) + choices.length) %
                choices.length;
              setSelected(choiceKey(choices[next]));
              return;
            }
            if ((e.key === "Enter" || e.key === "Tab") && choices[index]) {
              e.preventDefault();
              pick(choices[index]);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              return;
            }
          }
          if (
            e.key === "Enter" &&
            !e.shiftKey &&
            (workspace.sendKey !== "mod-enter" || e.ctrlKey || e.metaKey)
          ) {
            e.preventDefault();
            onSend();
          }
        }}
        onPaste={(e) => {
          const files = clipboardFiles(e.clipboardData);
          if (files.length) {
            e.preventDefault();
            onFiles(files);
          }
        }}
      />
    </>
  );
});

export function HarnessBadge() {
  return <Cpu size={15 * ICON_SCALE} />;
}
