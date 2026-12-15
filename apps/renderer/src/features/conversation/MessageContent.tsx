import {
  memo,
  useMemo,
  useState,
  useEffect,
  useRef,
  Children,
  isValidElement,
  type ComponentProps,
} from "react";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ListOrdered,
  WrapText,
} from "lucide-react";
import { useI18n } from "../../i18n/i18n";
import { highlightCode, type CodeToken } from "../../shared/codeHighlight";

const COLLAPSE_LINE_THRESHOLD = 24;

function extractCodeText(node: unknown): string {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(extractCodeText).join("");
  if (isValidElement<{ children?: unknown }>(node)) {
    return extractCodeText(node.props.children);
  }
  return "";
}

function splitTokensByLine(tokens: CodeToken[]): CodeToken[][] {
  const lines: CodeToken[][] = [[]];
  for (const tok of tokens) {
    const parts = tok.text.split("\n");
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ kind: tok.kind, text: part });
    });
  }
  if (lines.length > 1 && lines[lines.length - 1].length === 0) {
    lines.pop();
  }
  return lines;
}

function CodeBlock({ children, ...props }: ComponentProps<"pre">) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const [showLines, setShowLines] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const block = useRef<HTMLDivElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const code = Children.toArray(children).find((child) =>
    isValidElement<{ className?: string; children?: unknown }>(child),
  );
  const codeClassName = isValidElement<{ className?: string }>(code)
    ? code.props.className
    : undefined;
  const language = /language-([^ ]+)/.exec(codeClassName ?? "")?.[1];
  const rawText = useMemo(
    () =>
      isValidElement<{ children?: unknown }>(code)
        ? extractCodeText(code.props.children)
        : "",
    [code],
  );
  const lineCount = useMemo(
    () => (rawText ? rawText.replace(/\n$/, "").split("\n").length : 0),
    [rawText],
  );
  const isLong = lineCount > COLLAPSE_LINE_THRESHOLD;
  const [collapsed, setCollapsed] = useState(false);
  const tokens = useMemo(
    () => (language ? highlightCode(rawText, language) : null),
    [rawText, language],
  );
  const tokenLines = useMemo(
    () =>
      showLines
        ? splitTokensByLine(tokens ?? [{ kind: "plain", text: rawText }])
        : null,
    [showLines, tokens, rawText],
  );
  const [wrapped, setWrapped] = useState(() =>
    ["text", "plaintext", "txt"].includes(language ?? ""),
  );
  return (
    <div
      className={`code-block ${collapsed ? "is-collapsed" : ""}`}
      ref={block}
    >
      <div className="code-header">
        <span className="code-lang">
          {language || t("Code")}
          {lineCount > 1 && (
            <span className="code-line-count">{lineCount}L</span>
          )}
        </span>
        <div className="code-actions">
          {lineCount > 1 && (
            <button
              type="button"
              aria-pressed={showLines}
              aria-label={t("Line numbers")}
              onClick={() => setShowLines((value) => !value)}
            >
              <ListOrdered size={14} />
              <span>{t("Lines")}</span>
            </button>
          )}
          {isLong && (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? "Expand code" : "Collapse code")}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              <span>{t(collapsed ? "Expand" : "Collapse")}</span>
            </button>
          )}
          <button
            type="button"
            aria-pressed={wrapped}
            aria-label={t("Wrap lines")}
            onClick={() => setWrapped((value) => !value)}
          >
            <WrapText size={14} />
            <span>{t("Wrap lines")}</span>
          </button>
          <button
            type="button"
            aria-label={t("Copy code")}
            onClick={async () => {
              const text =
                rawText ||
                block.current?.querySelector("pre")?.textContent ||
                "";
              try {
                await navigator.clipboard.writeText(text);
                setError(false);
                setCopied(true);
                clearTimeout(timer.current);
                timer.current = setTimeout(() => setCopied(false), 2500);
              } catch {
                setError(true);
              }
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span aria-live="polite">
              {t(error ? "Copy failed" : copied ? "Copied" : "Copy code")}
            </span>
          </button>
        </div>
      </div>
      <pre
        {...props}
        className={
          [wrapped ? "code-wrapped" : "", showLines ? "has-line-numbers" : ""]
            .filter(Boolean)
            .join(" ") || undefined
        }
        tabIndex={0}
        aria-label={t("Code content")}
      >
        {tokenLines ? (
          <code className={codeClassName}>
            {tokenLines.map((line, rowIdx) => (
              <span className="code-line" key={rowIdx}>
                <span className="code-line-no" aria-hidden="true">
                  {rowIdx + 1}
                </span>
                <span className="code-line-text">
                  {line.length
                    ? line.map((tok, idx) =>
                        tok.kind === "plain" ? (
                          tok.text
                        ) : (
                          <span key={idx} className={`tok-${tok.kind}`}>
                            {tok.text}
                          </span>
                        ),
                      )
                    : "\u200b"}
                </span>
              </span>
            ))}
          </code>
        ) : tokens ? (
          <code className={codeClassName}>
            {tokens.map((tok, index) =>
              tok.kind === "plain" ? (
                tok.text
              ) : (
                <span key={index} className={`tok-${tok.kind}`}>
                  {tok.text}
                </span>
              ),
            )}
          </code>
        ) : (
          children
        )}
      </pre>
      {collapsed && (
        <button
          type="button"
          className="code-expand-bar"
          onClick={() => setCollapsed(false)}
        >
          <ChevronDown size={13} />
          <span>{t("Show all {count} lines", { count: lineCount })}</span>
        </button>
      )}
    </div>
  );
}
const components = {
  pre: CodeBlock,
  a: ({ children, ...props }: ComponentProps<"a">) =>
    props.href ? (
      <a {...props} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
};
export const MessageContent = memo(function MessageContent({
  text,
  pending = false,
  artifacts = [],
}: {
  text: string;
  pending?: boolean;
  artifacts?: { id: string; name: string; teamId: string }[];
}) {
  return (
    <div className={`message-text markdown ${pending ? "streaming-text" : ""}`}>
      <Markdown
        urlTransform={(url, key) => {
          if (key !== "href" || /^(https?:|mailto:|#|\/\/)/i.test(url))
            return defaultUrlTransform(url);
          let localPath = url.split(/[?#]/, 1)[0];
          try {
            localPath = decodeURIComponent(localPath);
          } catch {
            return "";
          }
          const normalized = localPath.replace(/\\/g, "/").replace(/^\.\//, "");
          const exact = artifacts.find(
            (a) => normalized === a.name.replace(/\\/g, "/"),
          );
          const file =
            exact ??
            (/^(?:[A-Za-z]:\/|\/|file:)/.test(normalized)
              ? [...artifacts]
                  .sort((a, b) => b.name.length - a.name.length)
                  .find((a) =>
                    normalized.endsWith("/" + a.name.replace(/\\/g, "/")),
                  )
              : undefined);
          return file
            ? `/api/product/teams/${file.teamId}/artifacts/${file.id}/download`
            : "";
        }}
        remarkPlugins={[remarkGfm]}
        components={components}
      >
        {text}
      </Markdown>
      {pending && <span className="stream-caret" aria-hidden="true" />}
    </div>
  );
});
