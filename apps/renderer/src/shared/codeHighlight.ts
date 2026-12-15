export type TokenKind =
  | "plain"
  | "comment"
  | "string"
  | "keyword"
  | "number"
  | "type"
  | "func"
  | "attr"
  | "punct"
  | "add"
  | "del";

export interface CodeToken {
  kind: TokenKind;
  text: string;
}

const JS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "keyof",
  "let",
  "namespace",
  "new",
  "null",
  "of",
  "package",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "satisfies",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const PY_KEYWORDS = new Set([
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "False",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "match",
  "None",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "True",
  "try",
  "while",
  "with",
  "yield",
]);

const RUST_GO_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "chan",
  "const",
  "continue",
  "crate",
  "defer",
  "else",
  "enum",
  "extern",
  "fallthrough",
  "false",
  "fn",
  "for",
  "func",
  "go",
  "goto",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "let",
  "loop",
  "map",
  "match",
  "mod",
  "move",
  "mut",
  "nil",
  "package",
  "pub",
  "range",
  "ref",
  "return",
  "select",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "switch",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "var",
  "where",
  "while",
]);

const SH_KEYWORDS = new Set([
  "case",
  "do",
  "done",
  "elif",
  "else",
  "esac",
  "export",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "return",
  "set",
  "then",
  "until",
  "while",
]);

const SQL_KEYWORDS = new Set([
  "ADD",
  "ALL",
  "ALTER",
  "AND",
  "AS",
  "ASC",
  "BETWEEN",
  "BY",
  "CASE",
  "CREATE",
  "DELETE",
  "DESC",
  "DISTINCT",
  "DROP",
  "ELSE",
  "END",
  "EXISTS",
  "FROM",
  "GROUP",
  "HAVING",
  "IN",
  "INDEX",
  "INNER",
  "INSERT",
  "INTO",
  "IS",
  "JOIN",
  "LEFT",
  "LIKE",
  "LIMIT",
  "NOT",
  "NULL",
  "ON",
  "OR",
  "ORDER",
  "OUTER",
  "PRIMARY",
  "RIGHT",
  "SELECT",
  "SET",
  "TABLE",
  "THEN",
  "UNION",
  "UPDATE",
  "VALUES",
  "WHEN",
  "WHERE",
  "WITH",
]);

function normalizeLang(lang?: string): string {
  const value = (lang ?? "").toLowerCase().trim();
  if (
    [
      "ts",
      "tsx",
      "typescript",
      "js",
      "jsx",
      "javascript",
      "mjs",
      "cjs",
    ].includes(value)
  )
    return "js";
  if (["py", "python"].includes(value)) return "py";
  if (["json", "jsonc"].includes(value)) return "json";
  if (["css", "scss", "less"].includes(value)) return "css";
  if (["html", "xml", "svg"].includes(value)) return "html";
  if (["sh", "bash", "zsh", "shell", "powershell", "ps1"].includes(value))
    return "sh";
  if (
    ["rs", "rust", "go", "golang", "c", "cpp", "java", "kt", "swift"].includes(
      value,
    )
  )
    return "cstyle";
  if (["sql"].includes(value)) return "sql";
  if (["yaml", "yml"].includes(value)) return "yaml";
  if (["diff", "patch"].includes(value)) return "diff";
  return "generic";
}

function pushToken(out: CodeToken[], kind: TokenKind, text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) last.text += text;
  else out.push({ kind, text });
}

function tokenizeDiff(source: string): CodeToken[] {
  const out: CodeToken[] = [];
  const lines = source.split(/(\n)/);
  for (const part of lines) {
    if (part === "\n") {
      pushToken(out, "plain", part);
    } else if (
      part.startsWith("+++") ||
      part.startsWith("---") ||
      part.startsWith("@@")
    ) {
      pushToken(out, "keyword", part);
    } else if (part.startsWith("+")) {
      pushToken(out, "add", part);
    } else if (part.startsWith("-")) {
      pushToken(out, "del", part);
    } else {
      pushToken(out, "plain", part);
    }
  }
  return out;
}

function tokenizeHtml(source: string): CodeToken[] {
  const out: CodeToken[] = [];
  const re =
    /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|(\/?>)|(\s+[A-Za-z_:][\w:.-]*)(?=\s*=)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (match.index > lastIndex) {
      pushToken(out, "plain", source.slice(lastIndex, match.index));
    }
    const [full, comment, tag, close, attr, str] = match;
    if (comment) pushToken(out, "comment", full);
    else if (tag) pushToken(out, "keyword", full);
    else if (close) pushToken(out, "punct", full);
    else if (attr) pushToken(out, "attr", full);
    else if (str) pushToken(out, "string", full);
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) {
    pushToken(out, "plain", source.slice(lastIndex));
  }
  return out;
}

function tokenizeCss(source: string): CodeToken[] {
  const out: CodeToken[] = [];
  const re =
    /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(@[a-zA-Z-]+)|(--[a-zA-Z0-9-]+)|([a-zA-Z-]+)(?=\s*:)|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|dvh|ms|s|deg)?\b)|([{}();:,])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (match.index > lastIndex) {
      pushToken(out, "plain", source.slice(lastIndex, match.index));
    }
    const [full, comment, str, atRule, customProp, prop, num, punct] = match;
    if (comment) pushToken(out, "comment", full);
    else if (str) pushToken(out, "string", full);
    else if (atRule) pushToken(out, "keyword", full);
    else if (customProp) pushToken(out, "type", full);
    else if (prop) pushToken(out, "attr", full);
    else if (num) pushToken(out, "number", full);
    else if (punct) pushToken(out, "punct", full);
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) {
    pushToken(out, "plain", source.slice(lastIndex));
  }
  return out;
}

function tokenizeJson(source: string): CodeToken[] {
  const out: CodeToken[] = [];
  const re =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*")(?=\s*:)|("(?:[^"\\]|\\.)*")|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|([{}[\]:,])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (match.index > lastIndex) {
      pushToken(out, "plain", source.slice(lastIndex, match.index));
    }
    const [full, comment, key, str, kw, num, punct] = match;
    if (comment) pushToken(out, "comment", full);
    else if (key) pushToken(out, "attr", full);
    else if (str) pushToken(out, "string", full);
    else if (kw) pushToken(out, "keyword", full);
    else if (num) pushToken(out, "number", full);
    else if (punct) pushToken(out, "punct", full);
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) {
    pushToken(out, "plain", source.slice(lastIndex));
  }
  return out;
}

export function highlightCode(source: string, language?: string): CodeToken[] {
  if (!source || source.length > 40000) {
    return [{ kind: "plain", text: source }];
  }
  const kind = normalizeLang(language);
  if (kind === "diff") return tokenizeDiff(source);
  if (kind === "html") return tokenizeHtml(source);
  if (kind === "css") return tokenizeCss(source);
  if (kind === "json") return tokenizeJson(source);

  const keywords =
    kind === "py"
      ? PY_KEYWORDS
      : kind === "cstyle"
        ? RUST_GO_KEYWORDS
        : kind === "sh"
          ? SH_KEYWORDS
          : kind === "sql"
            ? SQL_KEYWORDS
            : JS_KEYWORDS;

  const hashComment = kind === "py" || kind === "sh" || kind === "yaml";
  const dashComment = kind === "sql";

  const out: CodeToken[] = [];
  const re =
    /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|--[^\n]*)|(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|(\$[A-Za-z_][\w]*|--?[a-zA-Z][\w-]*)|\b([A-Za-z_][\w]*)\b|([{}()[\].,:;?+\-*/=<>!&|^~%]+)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    if (match.index > lastIndex) {
      pushToken(out, "plain", source.slice(lastIndex, match.index));
    }
    const [full, comment, str, num, shVar, ident, punct] = match;
    if (comment) {
      const isComment =
        comment.startsWith("/*") ||
        comment.startsWith("//") ||
        (hashComment && comment.startsWith("#")) ||
        (dashComment && comment.startsWith("--"));
      pushToken(out, isComment ? "comment" : "plain", full);
    } else if (str) {
      pushToken(out, "string", full);
    } else if (num) {
      pushToken(out, "number", full);
    } else if (shVar) {
      pushToken(out, kind === "sh" ? "attr" : "punct", full);
    } else if (ident) {
      const nextChar = source[re.lastIndex];
      const lookup = kind === "sql" ? ident.toUpperCase() : ident;
      if (keywords.has(lookup)) {
        pushToken(out, "keyword", full);
      } else if (nextChar === "(") {
        pushToken(out, "func", full);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(ident) && ident.length > 1) {
        pushToken(out, "type", full);
      } else if (kind === "yaml" && nextChar === ":") {
        pushToken(out, "attr", full);
      } else {
        pushToken(out, "plain", full);
      }
    } else if (punct) {
      pushToken(out, "punct", full);
    }
    lastIndex = re.lastIndex;
  }
  if (lastIndex < source.length) {
    pushToken(out, "plain", source.slice(lastIndex));
  }
  return out;
}
