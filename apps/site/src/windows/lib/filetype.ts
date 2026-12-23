// SPDX-License-Identifier: MIT
// Keep detection independent of the grammars so Preview can stream plain text.
export function filetype(name: string, text: string, override = "") {
  if (override) return override.toLowerCase();
  const ext = name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? "";
  if (source_language(ext)) return ext;
  if (/^#!.*python/.test(text)) return "py";
  if (/^#!.*\b(ba|a)?sh\b/.test(text)) return "sh";
  if (ext) return ext;
  const start = text.trimStart();
  if (/^diff --git |^--- [^\n]+\n\+\+\+ /.test(start)) return "diff";
  if (/^(?:<!doctype html\b|<html\b)/i.test(start)) return "html";
  if (/^#{1,6} .+\r?\n\r?\n/.test(start)) return "md";
  return "";
}

export function source_language(ext: string) {
  if (/^[cm]?[jt]sx?$/.test(ext)) return "javascript";
  if (/^(c|cpp|cc|h|hpp)$/.test(ext)) return "cpp";
  if (/^(sh|bash|ash)$/.test(ext)) return "shell";
  if (ext === "diff" || ext === "patch") return "diff";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "py" || ext === "json" || ext === "css" || ext === "sql") return ext;
}
