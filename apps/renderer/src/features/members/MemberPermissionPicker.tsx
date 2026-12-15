import { useEffect, useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { ShieldCheck, ChevronDown, Check } from "lucide-react";
import type { MemberPermissionPreset } from "@team/contracts/allocation";
import type { ExecutionConfig } from "@team/contracts/runtime";
import { api } from "../../services/service";
import { permissionMode } from "../execution/permissions";
import { harnessId } from "../models/harnessCatalog";
import { useI18n } from "../../i18n/i18n";

export type MemberPermissionOptions = {
  version: number;
  policy: "request" | "autonomous";
  defaultPreset: MemberPermissionPreset;
  options: { id: MemberPermissionPreset; label: string; available?: boolean }[];
};
export const currentMemberPreset = (
  config: ExecutionConfig,
): MemberPermissionPreset =>
  config.access === "read-only"
    ? "read-only"
    : (permissionMode(config) as MemberPermissionPreset) || "workspace-write";

export function MemberPermissionPicker({
  teamId,
  harness,
  value,
  onChange,
  disabled,
  compact,
  includeDefault,
  hostInlineOnly,
  sharedModel,
  refreshKey = 0,
  onOptions,
  onAdvanced,
}: {
  teamId: string;
  harness: string;
  value: MemberPermissionPreset | "team-default";
  onChange: (
    preset: MemberPermissionPreset | "team-default",
  ) => Promise<unknown> | void;
  disabled?: boolean;
  compact?: boolean;
  includeDefault?: boolean;
  hostInlineOnly?: boolean;
  sharedModel?: boolean;
  refreshKey?: number;
  onOptions?: (options: MemberPermissionOptions) => void;
  onAdvanced?: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const lock = useRef(false);
  const [options, setOptions] = useState<MemberPermissionOptions | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [retryPreset, setRetryPreset] = useState<
    MemberPermissionPreset | "team-default" | null
  >(null);
  const [revision, setRevision] = useState(0);
  const id = harnessId(harness);
  useEffect(() => {
    let active = true;
    setOptions(null);
    setError("");
    void api<MemberPermissionOptions>(
      `/product/teams/${encodeURIComponent(teamId)}/member-permission-options?harness=${encodeURIComponent(id)}`,
    )
      .then((result) => {
        if (active) {
          setOptions(result);
          onOptions?.(result);
        }
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [teamId, id, revision, refreshKey, onOptions]);
  const defaultLabel = options?.options.find(
    (o) => o.id === options.defaultPreset,
  )?.label;
  const choices = [
    ...(includeDefault
      ? [
          {
            id: "team-default",
            label: defaultLabel
              ? t("Team default: {permission}", { permission: t(defaultLabel) })
              : t("Team default"),
            help: "",
            available: true,
          },
        ]
      : []),
    ...(hostInlineOnly && sharedModel
      ? [
          {
            id: "read-only" as const,
            label: t("Read-only"),
            help: t("Read files without changing them."),
            available: true,
          },
          {
            id: "manual" as const,
            label: t("Ask first"),
            help: t("Approve project edits and supported checks individually."),
            available: true,
          },
        ]
      : (options?.options ?? [])
          .filter(
            (option) =>
              !hostInlineOnly ||
              option.id === "read-only" ||
              option.id === "full-access",
          )
          .map((option) => {
            if (hostInlineOnly && option.id === "full-access")
              return {
                ...option,
                label: t("Approve inline edits"),
                help: t("Approve changes to one or two existing text files."),
              };
            const needsSharedModel =
              id === "antigravity" &&
              option.id === "auto" &&
              sharedModel === false;
            return {
              ...option,
              available: option.available !== false && !needsSharedModel,
              label: t(option.label),
              help: t(
                needsSharedModel
                  ? "Choose a shared model to use automatic approval."
                  : option.available === false
                    ? "Unavailable for this Harness."
                    : (
                        {
                          "full-access":
                            "Read and write files across the device and run system commands.",
                          manual:
                            "You approve operations when the Harness asks.",
                          auto:
                            id === "antigravity"
                              ? "Automatically review file operations within the workspace."
                              : "The Harness reviews approval requests for you.",
                          "read-only": "Read files without changing them.",
                          "workspace-write": "Read and write in the workspace.",
                        } as const
                      )[option.id],
              ),
            };
          })),
  ];
  const currentValue =
    hostInlineOnly && value !== "read-only"
      ? sharedModel
        ? "manual"
        : "full-access"
      : value;
  const selected = choices.find((option) => option.id === currentValue);
  const save = async (next: MemberPermissionPreset | "team-default") => {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      await onChange(next);
      setRetryPreset(null);
      setOpen(false);
    } catch (error) {
      setRetryPreset(next);
      setError((error as Error).message);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  return (
    <>
      <DropdownMenu.Root
        modal={false}
        open={open}
        onOpenChange={(next) => {
          if (!saving) setOpen(next);
        }}
      >
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className={
              compact
                ? "runtime-choice member-permission-choice"
                : "field-select member-permission-field"
            }
            aria-label={t("Execution permissions")}
            disabled={disabled || saving || !options}
            aria-busy={saving || undefined}
          >
            <ShieldCheck size={16} aria-hidden />
            <span>
              {selected?.label ??
                t(
                  currentValue === "read-only"
                    ? "Read-only"
                    : currentValue === "full-access"
                      ? hostInlineOnly
                        ? sharedModel
                          ? "Ask first"
                          : "Approve inline edits"
                        : "Full access"
                      : currentValue === "team-default"
                        ? "Team default"
                        : "Custom permissions",
                )}
            </span>
            <ChevronDown size={compact ? 14 : 16} aria-hidden />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="runtime-popover member-permission-menu"
            side={compact ? "top" : "bottom"}
            align="start"
            sideOffset={6}
            collisionPadding={12}
          >
            <DropdownMenu.Label className="menu-heading">
              {t("Execution permissions")}
            </DropdownMenu.Label>
            <DropdownMenu.Separator className="separator" />
            <DropdownMenu.RadioGroup
              value={currentValue}
              onValueChange={(next) =>
                void save(next as MemberPermissionPreset | "team-default")
              }
            >
              {choices.map((option) => (
                <DropdownMenu.RadioItem
                  key={option.id}
                  value={option.id}
                  className="menu-item member-permission-option"
                  disabled={saving || option.available === false}
                  onSelect={(e) => e.preventDefault()}
                >
                  <span className="item-label">
                    <span>{option.label}</span>
                    {option.help && <small>{option.help}</small>}
                  </span>
                  <DropdownMenu.ItemIndicator>
                    <Check size={15} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            {onAdvanced && (
              <>
                <DropdownMenu.Separator className="separator" />
                <DropdownMenu.Item
                  className="menu-item"
                  onSelect={() => {
                    setOpen(false);
                    onAdvanced();
                  }}
                >
                  {t("Advanced settings")} →
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {error && (
        <span className="form-error" role="alert">
          {t(error)}{" "}
          <button
            type="button"
            className="text-button"
            disabled={saving}
            onClick={() =>
              retryPreset ? void save(retryPreset) : setRevision((v) => v + 1)
            }
          >
            {t("Retry")}
          </button>
        </span>
      )}
    </>
  );
}
