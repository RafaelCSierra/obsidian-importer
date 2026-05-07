/**
 * Obsidian Vault Importer — small generic helpers.
 * Pure functions, no Foundry API access. Easy to test in isolation.
 */

export const MODULE_ID = "obsidian-importer";

const DIACRITIC_RE = /[̀-ͯ]/g;
const ILLEGAL_FS_CHARS_RE = /[<>:"\/\\|?*]/g;

/**
 * Escape text for safe insertion into HTML.
 * Uses a DOM element so the browser does the work correctly for all edge cases.
 */
export function escapeHtml(text) {
  if (text == null) return "";
  const div = document.createElement("div");
  div.textContent = String(text);
  return div.innerHTML;
}

/**
 * Escape text for safe insertion into a double-quoted HTML attribute.
 */
export function escapeAttr(text) {
  if (text == null) return "";
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Normalize a name for fuzzy lookup: NFD decomposition, strip diacritics,
 * lowercase, collapse internal whitespace, trim. Used for the wikilink
 * nameIndex so accented variants resolve to the same key.
 */
export function normalizeName(text) {
  if (text == null) return "";
  return String(text)
    .normalize("NFD")
    .replace(DIACRITIC_RE, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Convert any string to a URL-safe slug. Useful for anchor IDs.
 */
export function slugify(text) {
  if (text == null) return "";
  return String(text)
    .normalize("NFD")
    .replace(DIACRITIC_RE, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Force forward-slash separators (POSIX style). Browsers may give back
 * webkitRelativePath with backslashes on Windows in some edge cases.
 */
export function posixPath(path) {
  return String(path ?? "").replace(/\\/g, "/");
}

/**
 * Split a posix path into { folder, fileName, baseName, ext }.
 */
export function splitPath(relativePath) {
  const path = posixPath(relativePath);
  const lastSlash = path.lastIndexOf("/");
  const folder = lastSlash >= 0 ? path.slice(0, lastSlash) : "";
  const fileName = lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
  const dot = fileName.lastIndexOf(".");
  const baseName = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : "";
  return { folder, fileName, baseName, ext };
}

/**
 * Strip Obsidian-style numeric folder prefix ("01 - ") for display purposes.
 * "04 - NPCs" → "NPCs"; "Imagens" → "Imagens".
 */
export function stripFolderPrefix(name) {
  return String(name ?? "").replace(/^\d+\s*-\s*/, "").trim();
}

/**
 * Sanitize a file or folder name by removing characters illegal on common
 * filesystems (Windows). Preserves accents and spaces — Foundry's FilePicker
 * supports them.
 */
export function sanitizeFileName(name) {
  return String(name ?? "")
    .replace(ILLEGAL_FS_CHARS_RE, "_")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Yield to the event loop so the browser can paint between batches.
 */
export function yieldToBrowser() {
  return new Promise(r => setTimeout(r, 0));
}

/**
 * Read a File (from input/webkitdirectory) as UTF-8 text.
 */
export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, "utf-8");
  });
}

/**
 * Format a relative folder path by replacing slashes with " / " for display.
 */
export function displayPath(path) {
  return posixPath(path).replace(/\//g, " / ");
}

/**
 * Localize with the OBSIDIAN_IMPORTER namespace, with fallback to the key
 * when game.i18n isn't ready yet.
 */
export function L(key, data = null) {
  if (typeof game === "undefined" || !game.i18n) return key;
  return data ? game.i18n.format(key, data) : game.i18n.localize(key);
}
