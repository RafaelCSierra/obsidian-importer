/**
 * Obsidian Vault Importer — wikilink resolver.
 *
 * Two phases:
 *   - Pass 4 (during conversion): every `[[X]]` becomes a placeholder
 *     `<a class="oi-wikilink" data-target="..." data-alias="...">...</a>`.
 *   - Pass 5 (after all journals exist): scan each journal's HTML, replace
 *     placeholders with `@UUID[JournalEntry.id]{alias}` enricher syntax (or a
 *     `oi-broken-link` span if the target can't be resolved).
 *
 * The two-pass approach exists because note A may wikilink to note B that
 * gets created later in the same import run.
 */

import { MODULE_ID, escapeAttr, escapeHtml, normalizeName, posixPath } from "./utils.mjs";

const PLACEHOLDER_RE = /<a class="oi-wikilink"([^>]*)>([^<]*)<\/a>/g;

/**
 * Build the lookup index for wikilink resolution.
 *
 * Index keys are normalized (lowercase, no diacritics, collapsed spaces).
 * Each key maps to an array of candidates so the resolver can pick the best
 * match using the configured ambiguity strategy.
 *
 * @param {Array} mds  parsed markdowns: [{ sourcePath, baseName, frontmatter, folderPath }]
 * @returns {Map<string, Array<Candidate>>}
 *
 * @typedef {Object} Candidate
 * @property {string}  sourcePath
 * @property {string}  displayName  original baseName (preserved case)
 * @property {string}  folderPath
 * @property {boolean} viaAlias     true when this entry was indexed via an alias
 */
export function buildNameIndex(mds) {
  /** @type {Map<string, Candidate[]>} */
  const index = new Map();

  const add = (key, candidate) => {
    if (!key) return;
    const list = index.get(key);
    if (list) list.push(candidate);
    else index.set(key, [candidate]);
  };

  for (const md of mds) {
    const baseCandidate = {
      sourcePath: md.sourcePath,
      displayName: md.baseName,
      folderPath: md.folderPath,
      viaAlias: false,
    };
    add(normalizeName(md.baseName), baseCandidate);

    const aliases = md.frontmatter?.aliases;
    if (Array.isArray(aliases)) {
      for (const alias of aliases) {
        if (typeof alias !== "string") continue;
        add(normalizeName(alias), { ...baseCandidate, viaAlias: true });
      }
    }
  }

  return index;
}

/**
 * Resolver used by the Markdown converter during Pass 4.
 * Always emits a placeholder anchor — final resolution happens in Pass 5.
 */
export function placeholderResolver(target, alias) {
  const visible = alias && alias.trim() ? alias.trim() : target;
  return `<a class="oi-wikilink"`
    + ` data-target="${escapeAttr(target)}"`
    + ` data-alias="${escapeAttr(visible)}">`
    + escapeHtml(visible)
    + `</a>`;
}

/**
 * Resolve a single wikilink target to a final href fragment using the index
 * + plannedJournalIds (sourcePath → journalId Map). Returns either an
 * enricher-syntax string (`@UUID[…]{label}`) or a broken-link span.
 *
 * @param {string} target          name from the [[…]] before any alias
 * @param {string} alias           label to display
 * @param {Map<string, Candidate[]>} nameIndex
 * @param {Map<string, string>}    plannedJournalIds  sourcePath → journal id
 * @param {string} currentSourcePath
 * @param {Object} options
 * @param {string} options.ambiguityStrategy   "preferSameFolder" | "alphabetical"
 * @param {Function} options.onWarning         warning → void
 */
export function resolveWikilink(
  target,
  alias,
  nameIndex,
  plannedJournalIds,
  currentSourcePath,
  options,
) {
  const display = alias && alias.trim() ? alias.trim() : target;

  // Strip section/block refs from the lookup key.
  const { name: lookupName, isBlockRef } = parseWikilinkTarget(target);
  const candidates = nameIndex.get(normalizeName(lookupName)) ?? [];

  if (candidates.length === 0) {
    options.onWarning?.({
      kind: "brokenWikilink",
      target,
      source: currentSourcePath,
    });
    return brokenSpan(target, display);
  }

  const chosen = pickCandidate(candidates, currentSourcePath, options.ambiguityStrategy);
  if (candidates.length > 1) {
    options.onWarning?.({
      kind: "ambiguousWikilink",
      target,
      source: currentSourcePath,
      chosen: chosen.sourcePath,
    });
  }

  const journalId = plannedJournalIds.get(chosen.sourcePath);
  if (!journalId) {
    options.onWarning?.({
      kind: "brokenWikilink",
      target,
      source: currentSourcePath,
    });
    return brokenSpan(target, display);
  }

  if (isBlockRef) {
    options.onWarning?.({
      kind: "blockRefUnsupported",
      target,
      source: currentSourcePath,
    });
  }

  // Enricher syntax — Foundry will turn this into a clickable link at render time.
  return `@UUID[JournalEntry.${journalId}]{${escapeEnricherLabel(display)}}`;
}

function parseWikilinkTarget(raw) {
  // raw arrives without the alias (caller already stripped it before passing).
  const isBlockRef = raw.includes("#^");
  const hashIdx = raw.indexOf("#");
  const name = hashIdx >= 0 ? raw.slice(0, hashIdx).trim() : raw.trim();
  const anchor = hashIdx >= 0 ? raw.slice(hashIdx + 1).trim() : "";
  return { name, anchor, isBlockRef };
}

function pickCandidate(candidates, currentSourcePath, strategy) {
  if (candidates.length === 1) return candidates[0];

  if (strategy === "preferSameFolder") {
    const currentFolder = posixPath(currentSourcePath).split("/").slice(0, -1).join("/");
    const sameFolder = candidates.filter(c => c.folderPath === currentFolder);
    if (sameFolder.length === 1) return sameFolder[0];
    if (sameFolder.length > 1) return alphabetical(sameFolder);
    // Prefer non-alias matches over alias matches.
    const nonAlias = candidates.filter(c => !c.viaAlias);
    if (nonAlias.length) return alphabetical(nonAlias);
  }

  return alphabetical(candidates);
}

function alphabetical(list) {
  return [...list].sort((a, b) => a.sourcePath.localeCompare(b.sourcePath))[0];
}

function brokenSpan(target, display) {
  return `<span class="oi-broken-link" data-target="${escapeAttr(target)}">${escapeHtml(display)}</span>`;
}

/**
 * Enricher labels are plain text but `}` would terminate the label, so escape it.
 */
function escapeEnricherLabel(text) {
  return String(text).replace(/[{}]/g, "");
}

// =========================================================================
// Pass 5 — placeholder substitution on stored HTML
// =========================================================================

const ATTR_TARGET_RE = /\bdata-target="([^"]*)"/;
const ATTR_ALIAS_RE  = /\bdata-alias="([^"]*)"/;

/**
 * Replace placeholder anchors in an HTML string with final wikilink output.
 * Returns { html, changed }.
 */
export function replacePlaceholdersInHtml(html, finalResolver) {
  if (!html || !html.includes('class="oi-wikilink"')) {
    return { html: html ?? "", changed: false };
  }

  let changed = false;
  const out = html.replace(PLACEHOLDER_RE, (match, attrs) => {
    const target = decodeHtmlAttr(attrs.match(ATTR_TARGET_RE)?.[1] ?? "");
    const alias = decodeHtmlAttr(attrs.match(ATTR_ALIAS_RE)?.[1] ?? "");
    if (!target) return match;
    changed = true;
    return finalResolver(target, alias);
  });
  return { html: out, changed };
}

/**
 * Walk every page of every just-imported journal and replace placeholders.
 *
 * @param {Map<string, JournalEntry>} journalsBySourcePath
 * @param {Map<string, string>}       plannedJournalIds   sourcePath → id
 * @param {Map<string, Candidate[]>}  nameIndex
 * @param {Object} options
 * @param {string} options.ambiguityStrategy
 * @param {Function} options.onWarning
 */
export async function resolveAllPlaceholders(journalsBySourcePath, plannedJournalIds, nameIndex, options) {
  for (const [sourcePath, journal] of journalsBySourcePath) {
    const updates = [];
    for (const page of journal.pages) {
      const html = page?.text?.content ?? "";
      const finalResolver = (target, alias) =>
        resolveWikilink(target, alias, nameIndex, plannedJournalIds, sourcePath, options);
      const { html: newHtml, changed } = replacePlaceholdersInHtml(html, finalResolver);
      if (changed) {
        updates.push({ _id: page.id, "text.content": newHtml });
      }
    }
    if (updates.length) {
      await journal.updateEmbeddedDocuments("JournalEntryPage", updates);
    }
  }
}

function decodeHtmlAttr(value) {
  if (!value) return "";
  // Reverse the escapes used by escapeAttr (&amp; &quot; &#39; &lt; &gt;).
  return String(value)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
