import { useState } from "react";
import type { HostExecution } from "@team/contracts/product";
import {
  api,
  product,
  resolveModelConnection,
  useProduct,
} from "../../services/service";
import { ModelPicker } from "../models/ModelPicker";
import { useModelCatalog } from "../models/useModelCatalog";
import { resolveHostModel } from "../models/hostModelCatalog";
import { chooseModel, type ModelChoice } from "../models/modelCatalog";
import { StatusDot, statusKind } from "../../design-system/StatusIndicators";
import { useI18n } from "../../i18n/i18n";

const infrastructureLabel = {
  provider_access: "The model provider denied access.",
  provider_quota:
    "The model provider requires available credits or a payment method.",
  provider_rate_limit: "The model provider rate or quota limit was reached.",
  provider_unavailable: "The model provider could not serve the request.",
  provider_network: "Model provider connection failed.",
} satisfies Record<NonNullable<HostExecution["infrastructureFault"]>, string>;

const executionErrorCopy = (message: string) =>
  message === "Service stopped before execution was reconciled."
    ? "Previous session closed before this task finished. Continue running or mark it interrupted."
    : message ===
        "Service stopped before native execution was dispatched. This work can be retried."
      ? "Previous session closed before starting this task. You can retry it now."
      : message;

const missingResponse =
  "The model connection did not complete its response. Check the connection and retry the turn.";

/** Displays the work outcome and the associated execution state. */
export function ExecutionReceipt({
  execution,
  teamId,
  memberId,
}: {
  execution: HostExecution;
  teamId: string;
  memberId?: string;
}) {
  const { t } = useI18n();
  const { workspace } = useProduct();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const host = workspace?.executions?.[teamId]?.host;
  const member = workspace?.members.find(
    (m) => m.teamId === teamId && m.id === memberId,
  );
  const config = memberId ? member?.executionConfig : host?.config;
  const catalog = useModelCatalog(
    teamId,
    config?.harness ?? "codex",
    switching && !!config,
    !memberId,
  );
  const recovering = execution.status === "recovery_required";
  const action = async (
    operation: "retry" | "reconcile",
    model?: string,
    choice?: ModelChoice,
  ) => {
    if (busy || !execution.revision) return;
    setBusy(true);
    setError("");
    try {
      const target =
        model && choice && config
          ? await (memberId
              ? chooseModel(config, model, choice, resolveModelConnection)
              : resolveHostModel(config, model, choice, resolveModelConnection))
          : undefined;
      await api(
        `/teams/${encodeURIComponent(teamId)}/works/${encodeURIComponent(execution.workId)}/${operation}`,
        {
          expectedRevision: execution.revision,
          ...(target ? { config: target } : {}),
        },
      );
      setSwitching(false);
      await product.refresh();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (execution.adjusted)
    return (
      <div className="execution-receipt superseded" role="status">
        <StatusDot
          kind={statusKind("superseded")}
          label={t("The user adjusted this task.")}
        />
      </div>
    );
  const failed = ["failed", "interrupted", "recovery_required"].includes(
    execution.status,
  );
  const cause =
    execution.infrastructureFault &&
    infrastructureLabel[execution.infrastructureFault];
  const errorText =
    cause && execution.error === missingResponse ? undefined : execution.error;
  return (
    <div
      className={`execution-receipt ${execution.status}`}
      data-execution-status={execution.executionStatus}
      role={failed ? "alert" : "status"}
    >
      <StatusDot
        kind={statusKind(execution.status)}
        label={t(execution.status)}
      />
      {failed && execution.executionStatus === "completed" && (
        <p className="execution-receipt-detail">{t("Execution completed")}</p>
      )}
      {cause && cause !== execution.error && (
        <p className="execution-receipt-detail">{t(cause)}</p>
      )}
      {errorText && (
        <p className="execution-receipt-error">
          {t(executionErrorCopy(errorText))}
        </p>
      )}
      {execution.detail && execution.detail !== execution.error && (
        <p className="execution-receipt-detail">{t(execution.detail)}</p>
      )}
      {failed && execution.actionable && execution.revision !== undefined && (
        <div className="execution-receipt-actions" aria-busy={busy}>
          <button
            type="button"
            className="primary-button"
            disabled={busy}
            onClick={() => void action("retry")}
          >
            {t(busy ? "Working…" : recovering ? "Continue execution" : "Retry")}
          </button>
          {recovering && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => void action("reconcile")}
            >
              {t("Mark as interrupted")}
            </button>
          )}
          {!recovering && config && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => setSwitching(!switching)}
            >
              {t("Switch model and retry")}
            </button>
          )}
          {switching && config && (
            <ModelPicker
              value={config.model}
              models={catalog.models}
              disabled={busy}
              showSource
              onChange={(model, choice) => {
                if (model && choice) void action("retry", model, choice);
              }}
            />
          )}
          {error && (
            <p className="form-error" role="alert">
              {t(error)}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
