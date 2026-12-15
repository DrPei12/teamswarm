import { useEffect, useState } from "react";
import { FileCode2 } from "lucide-react";
import type { ExecutionApproval } from "@team/contracts/runtime";
import { api, product } from "../../services/service";
import { useI18n } from "../../i18n/i18n";
import type { Workspace } from "../../state/store";
import {
  useQuestionDraft,
  updateQuestionDraft,
  discardQuestionDraft,
  retainPendingQuestionDrafts,
  questionDraftRevision,
} from "../composer/questionDrafts";

function approvalDetails(text: string): string {
  try {
    const input = JSON.parse(text);
    if (!input || typeof input !== "object" || Array.isArray(input))
      return text;
    const {
      threadId: _thread,
      turnId: _turn,
      itemId: _item,
      ...details
    } = input;
    const { command, cwd, reason, ...rest } = details;
    return (
      [
        command &&
          (Array.isArray(command) ? command.join(" ") : String(command)),
        cwd && String(cwd),
        reason && String(reason),
        Object.keys(rest).length ? JSON.stringify(rest, null, 2) : null,
      ]
        .filter(Boolean)
        .join("\n\n") || text
    );
  } catch {
    return text;
  }
}

type InlineReplacement = {
  path: string;
  expectedSha256: string | null;
  oldText: string;
  newText: string;
};

function inlineReplacements(details: string): InlineReplacement[] | null {
  try {
    const edits = JSON.parse(details);
    // Keep the original approval visible if a future or older payload has a
    // different shape. A preview must cover every operation being approved.
    if (
      !Array.isArray(edits) ||
      !edits.length ||
      edits.some(
        (edit) =>
          !edit ||
          Object.keys(edit).length !== 4 ||
          typeof edit.path !== "string" ||
          !(
            (edit.expectedSha256 === null && edit.oldText === "") ||
            (typeof edit.expectedSha256 === "string" &&
              /^[a-f0-9]{64}$/.test(edit.expectedSha256))
          ) ||
          typeof edit.oldText !== "string" ||
          typeof edit.newText !== "string",
      )
    )
      return null;
    return edits;
  } catch {
    return null;
  }
}

function InlineApproval({ details }: { details: string }) {
  const { t } = useI18n();
  const edits = inlineReplacements(details);
  if (!edits) return <pre>{details}</pre>;
  return (
    <div
      className="approval-edits"
      role="region"
      tabIndex={0}
      aria-label={t("Review changes")}
    >
      {edits.map((edit, index) => (
        <div className="approval-edit" key={index}>
          <div className="approval-path">
            <FileCode2 size={14} aria-hidden="true" />
            <bdi dir="ltr">{edit.path}</bdi>
            {edit.expectedSha256 === null && <span>{t("New file")}</span>}
          </div>
          {(
            [
              ["removed", edit.oldText],
              ["added", edit.newText],
            ] as const
          )
            .filter(
              ([kind]) => edit.expectedSha256 !== null || kind !== "removed",
            )
            .map(([kind, value]) => (
              <div key={kind} className={"approval-edit-line " + kind}>
                <span aria-hidden="true">{kind === "removed" ? "−" : "+"}</span>
                <span className="sr-only">
                  {t(kind === "removed" ? "Original text" : "Replacement text")}
                </span>
                <code dir="ltr">
                  {value.trim() ? value : JSON.stringify(value)}
                </code>
              </div>
            ))}
        </div>
      ))}
      <details>
        <summary>{t("Full edit request")}</summary>
        <pre>{details}</pre>
      </details>
    </div>
  );
}

function CommandApproval({ details }: { details: string }) {
  const { t } = useI18n();
  let command: string[], cwd: string, reason: string, timeoutMs: number;
  try {
    ({ command, cwd, reason, timeoutMs } = JSON.parse(details));
    if (
      !Array.isArray(command) ||
      !command.every((c) => typeof c === "string") ||
      typeof cwd !== "string" ||
      typeof reason !== "string" ||
      !Number.isInteger(timeoutMs)
    )
      return <pre>{details}</pre>;
  } catch {
    return <pre>{details}</pre>;
  }
  return (
    <div className="host-command-preview">
      <p>{reason}</p>
      <pre dir="ltr">
        <code>
          {command.map((arg, index) => (
            <span key={index}>
              {index > 0 ? " " : ""}
              {index === 0 && /[\\/]node\.exe$/i.test(arg)
                ? "node"
                : /^[\w./:@-]+$/.test(arg)
                  ? arg
                  : JSON.stringify(arg)}
            </span>
          ))}
        </code>
      </pre>
      <bdi dir="ltr">{cwd}</bdi>
      <details>
        <summary>{t("Exact arguments")}</summary>
        <pre dir="ltr">{JSON.stringify(command, null, 2)}</pre>
      </details>
      <small>
        {t(
          "Read-only project · Temporary files only · Network off · {seconds}s limit",
          { seconds: String(timeoutMs / 1000) },
        )}
      </small>
    </div>
  );
}

type Answer = { accepted: boolean; answers?: string[][] };

function QuestionRequest({
  request,
  member,
  busy,
  onSend,
}: {
  request: ExecutionApproval;
  member?: string;
  busy: boolean;
  onSend: (answer: Answer) => void;
}) {
  const { t } = useI18n();
  const questions = request.questions ?? [];
  const { chosen, other } = useQuestionDraft(request.id);
  const answers = questions.map((_, i) => [
    ...(chosen[i] ?? []),
    ...(other[i]?.trim() ? [other[i].trim()] : []),
  ]);
  const complete = answers.every(
    (a, i) => a.length > 0 && (questions[i].multiSelect || a.length === 1),
  );
  const choose = (index: number, label: string, multi: boolean) => {
    updateQuestionDraft(request.id, request.teamId, (old) => ({
      chosen: questions.map((_, i) => {
        const values = old.chosen[i] ?? [];
        return i !== index
          ? values
          : !multi
            ? [label]
            : values.includes(label)
              ? values.filter((v) => v !== label)
              : [...values, label];
      }),
      other: questions.map((_, i) =>
        !multi && i === index ? "" : (old.other[i] ?? ""),
      ),
    }));
  };
  const write = (index: number, value: string, multi: boolean) => {
    updateQuestionDraft(request.id, request.teamId, (old) => ({
      chosen: questions.map((_, i) =>
        !multi && value.trim() && i === index ? [] : (old.chosen[i] ?? []),
      ),
      other: questions.map((_, i) =>
        i === index ? value : (old.other[i] ?? ""),
      ),
    }));
  };
  return (
    <section
      className="approval-request question-request"
      aria-label={t("Needs your answer")}
    >
      <div className="approval-heading">
        <strong>{t("Needs your answer")}</strong>
        <span>{member}</span>
      </div>
      {questions.map((q, i) => (
        <fieldset className="question-item" key={i} disabled={busy}>
          <legend>
            {q.header && <span className="question-header">{q.header}</span>}
            {q.question}
          </legend>
          {q.multiSelect && <small>{t("Select all that apply")}</small>}
          {q.options.map((o) => (
            <label className="question-option" key={o.label}>
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={`${request.id}:${i}`}
                checked={chosen[i]?.includes(o.label) ?? false}
                onChange={() => choose(i, o.label, !!q.multiSelect)}
              />
              <span>
                <span>{o.label}</span>
                {o.description && <small>{o.description}</small>}
              </span>
            </label>
          ))}
          {q.allowOther && (
            <input
              className="question-other"
              value={other[i] ?? ""}
              maxLength={2000}
              aria-label={t(q.options.length ? "Other answer" : "Your answer")}
              placeholder={t(q.options.length ? "Other answer" : "Your answer")}
              onChange={(e) => write(i, e.target.value, !!q.multiSelect)}
            />
          )}
        </fieldset>
      ))}
      <div className="approval-actions">
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => onSend({ accepted: false })}
        >
          {t("Skip")}
        </button>
        <button
          className="primary-button"
          disabled={busy || !complete}
          onClick={() => onSend({ accepted: true, answers })}
        >
          {t("Send answer")}
        </button>
      </div>
    </section>
  );
}

export function ApprovalRequests({
  teamId,
  memberId,
  workspace,
  onPending,
}: {
  teamId: string;
  onPending?: (workIds: string[]) => void;
  memberId?: string;
  workspace: Workspace;
}) {
  const { t } = useI18n();
  const [requests, setRequests] = useState<ExecutionApproval[]>([]);
  const [error, setError] = useState("");
  const [answerError, setAnswerError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [revision, reload] = useState(0);
  const cursor = workspace.executions?.[teamId]?.latestEvent;
  useEffect(() => setAnswerError(""), [teamId, memberId]);
  useEffect(() => {
    onPending?.(
      requests.filter((r) => r.teamId === teamId).map((r) => r.workId),
    );
  }, [requests, teamId, onPending]);
  useEffect(() => {
    let active = true;
    const draftRevision = questionDraftRevision();
    void api<ExecutionApproval[]>(
      `/teams/${encodeURIComponent(teamId)}/approvals`,
    )
      .then((rows) => {
        if (active) {
          setRequests(rows.filter((a) => !memberId || a.memberId === memberId));
          retainPendingQuestionDrafts(
            teamId,
            new Set(rows.map((request) => request.id)),
            draftRevision,
          );
          setError("");
        }
      })
      .catch((e) => {
        if (active) setError((e as Error).message);
      });
    return () => {
      active = false;
    };
  }, [teamId, memberId, cursor, revision]);
  const send = async (request: ExecutionApproval, answer: Answer) => {
    setBusy(request.id);
    setAnswerError("");
    try {
      await api(
        `/teams/${encodeURIComponent(teamId)}/approvals/${encodeURIComponent(request.id)}`,
        { ...answer, language: workspace.language },
      );
      setRequests((old) => old.filter((a) => a.id !== request.id));
      discardQuestionDraft(request.id);
      await product.refresh();
    } catch (e) {
      setAnswerError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (!requests.length && !error && !answerError) return null;
  return (
    <div
      className="approval-requests"
      role="region"
      aria-label={t("Pending requests")}
    >
      {requests.map((request) =>
        request.kind === "question" ? (
          <QuestionRequest
            key={request.id}
            request={request}
            member={
              workspace.members.find((m) => m.id === request.memberId)?.name
            }
            busy={!!busy}
            onSend={(answer) => void send(request, answer)}
          />
        ) : (
          <section
            className="approval-request"
            data-host-approval={
              ["team_host_inline_edit", "team_host_check"].includes(
                request.tool,
              ) || undefined
            }
            key={request.id}
            aria-label={t("Approval required")}
          >
            <div className="approval-heading">
              <strong>
                {t(
                  request.tool === "team_host_inline_edit"
                    ? "Approve project text edits"
                    : request.tool === "team_host_check"
                      ? "Run project check?"
                      : "Approval required",
                )}
              </strong>
              <span>
                {workspace.members.find((m) => m.id === request.memberId)?.name}
              </span>
            </div>
            {request.tool !== "team_host_inline_edit" &&
              request.tool !== "team_host_check" && (
                <span>
                  {t(
                    (
                      {
                        "item/commandExecution/requestApproval": "Run command",
                        "item/fileChange/requestApproval": "Edit file",
                        "item/permissions/requestApproval":
                          "Execution permissions",
                        Bash: "Run command",
                        Write: "Edit file",
                        Edit: "Edit file",
                        team_write_file: "Edit file",
                        team_memory_change: "Approve project memory change",
                        team_edit_file: "Edit file",
                        team_set_member_permissions:
                          "Change member permissions",
                      } as Record<string, string>
                    )[request.tool] ?? request.tool,
                  )}
                </span>
              )}
            {request.memberChange ? (
              <div className="approval-member-change">
                <p>
                  {t(request.memberChange.current)} →{" "}
                  {t(request.memberChange.requested)}
                </p>
                <p>{request.memberChange.reason}</p>
                {request.details && (
                  <pre>{approvalDetails(request.details)}</pre>
                )}
                <small>
                  {t(
                    "Applies to future executions. Running turns keep their permissions.",
                  )}
                </small>
              </div>
            ) : request.tool === "team_host_inline_edit" ? (
              <InlineApproval details={request.details} />
            ) : request.tool === "team_host_check" ? (
              <CommandApproval details={request.details} />
            ) : (
              <pre>{approvalDetails(request.details)}</pre>
            )}
            <div className="approval-actions">
              {[false, true].map((accepted) => (
                <button
                  key={String(accepted)}
                  className={accepted ? "primary-button" : "secondary-button"}
                  disabled={!!busy}
                  onClick={() => void send(request, { accepted })}
                >
                  {t(
                    accepted
                      ? request.kind === "member-permissions"
                        ? "Approve change"
                        : "Allow once"
                      : "Decline",
                  )}
                </button>
              ))}
            </div>
          </section>
        ),
      )}
      {answerError && (
        <p role="alert" className="form-error">
          {t(answerError)}
        </p>
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
          <button className="text-button" onClick={() => reload((n) => n + 1)}>
            {t("Retry")}
          </button>
        </p>
      )}
    </div>
  );
}
