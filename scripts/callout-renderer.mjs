/**
 * Obsidian Vault Importer — callout renderer.
 *
 * Renders Obsidian-style callouts to HTML. Detects which callouts qualify as
 * "GM secrets" so the pipeline can decide whether to keep them inline or
 * promote them into separate GM-only journal pages.
 *
 * Public API:
 *   - isSecretCallout(type, title) → boolean
 *   - renderCallout({ type, title, foldable, bodyHtml }) → string
 */

import { escapeHtml, escapeAttr, slugify } from "./utils.mjs";

const KNOWN_TYPES = new Set([
  "note", "info", "tip", "success", "question", "warning", "danger", "error",
  "quote", "abstract", "example", "todo",
]);

const SECRET_TITLE_RE = /(🔒|secret|segredo|gm[- ]?only|spoiler)/i;

/**
 * Heuristic — a "GM secret" callout is one that can be hidden from players.
 * Driven by the title: any callout whose title contains 🔒, "segredo",
 * "secret", "gm-only" or "spoiler" is treated as a secret. The callout *type*
 * (warning/danger/etc.) is only a visual style — `[!warning]` without the
 * marker stays public, so the user can use semantic types freely.
 */
export function isSecretCallout(type, title) {
  return SECRET_TITLE_RE.test(String(title ?? ""));
}

/**
 * Build the HTML for a callout block.
 *
 * @param {Object} opts
 * @param {string}  opts.type      e.g. "warning"
 * @param {string}  opts.title     plain text title (may include emoji)
 * @param {string}  opts.bodyHtml  pre-rendered HTML body
 * @param {boolean} opts.foldable  whether to render as <details>
 * @param {boolean} opts.open      starting state when foldable
 * @returns {string}
 */
export function renderCallout({ type, title, bodyHtml, foldable = false, open = true }) {
  const safeType = sanitizeType(type);
  const cls = `oi-callout oi-callout-${safeType}`;
  const dataAttr = `data-callout="${escapeAttr(safeType)}"`;
  const titleHtml = renderTitle(title, safeType);

  if (foldable) {
    const openAttr = open ? " open" : "";
    return `<details class="${cls}" ${dataAttr}${openAttr}>`
      + `<summary class="oi-callout-title">${titleHtml}</summary>`
      + (bodyHtml || "")
      + `</details>`;
  }

  return `<aside class="${cls}" ${dataAttr}>`
    + `<p class="oi-callout-title">${titleHtml}</p>`
    + (bodyHtml || "")
    + `</aside>`;
}

function renderTitle(title, type) {
  const text = (title && title.trim()) || defaultTitle(type);
  return escapeHtml(text);
}

function defaultTitle(type) {
  // Capitalize the type name as a fallback title.
  return type.charAt(0).toUpperCase() + type.slice(1);
}

function sanitizeType(type) {
  const t = String(type ?? "note").toLowerCase().trim();
  if (KNOWN_TYPES.has(t)) return t;
  // Allow any alphanumeric type but keep it short and safe.
  if (/^[a-z0-9]+$/.test(t)) return t;
  return "note";
}

/**
 * Strip the leading `>` markers from each line of a callout body so the
 * remaining content can be re-fed to a Markdown parser.
 */
export function stripCalloutPrefix(rawBody) {
  return String(rawBody ?? "")
    .split("\n")
    .map(line => line.replace(/^>\s?/, ""))
    .join("\n");
}

/**
 * Build a stable id for a secret block so the page name is unique within a journal.
 */
export function secretBlockId(title, index) {
  const base = slugify(title || `secret-${index + 1}`);
  return base || `secret-${index + 1}`;
}
