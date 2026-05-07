/**
 * Obsidian Vault Importer — journal writer.
 *
 * Locates and persists JournalEntry documents. Matches existing journals by
 * the unique `flags.<MODULE_ID>.sourcePath` so repeated imports update in
 * place (preserving the JournalEntry id, which keeps wikilinks in other
 * journals working).
 */

import { MODULE_ID } from "./utils.mjs";

/**
 * Find a previously-imported JournalEntry by its vault-relative source path.
 */
export function findJournalBySourcePath(sourcePath) {
  return game.journal.find(j =>
    j.getFlag(MODULE_ID, "sourcePath") === sourcePath
  );
}

/**
 * Build the flags object stored on every imported JournalEntry.
 */
export function buildFlags({ sourcePath, sourceMtime, frontmatter }) {
  return {
    [MODULE_ID]: {
      sourcePath,
      sourceMtime: sourceMtime ?? null,
      frontmatter: frontmatter ?? null,
      importedAt: Date.now(),
      version: 1,
    },
  };
}

/**
 * Create a new JournalEntry from prepared page data.
 * @returns {JournalEntry}
 */
export async function createJournal({ name, folderId, pages, flags }) {
  return JournalEntry.create({
    name,
    folder: folderId ?? undefined,
    pages,
    flags,
  });
}

/**
 * Replace all pages on an existing JournalEntry and refresh the flags.
 * Preserves the journal id (and therefore any UUIDs already pointing to it).
 */
export async function updateJournal(journal, { name, pages, flags }) {
  const oldIds = journal.pages.map(p => p.id);
  if (oldIds.length) {
    await journal.deleteEmbeddedDocuments("JournalEntryPage", oldIds);
  }
  if (pages.length) {
    await journal.createEmbeddedDocuments("JournalEntryPage", pages);
  }
  const updates = { [`flags.${MODULE_ID}`]: flags[MODULE_ID] };
  if (name && name !== journal.name) updates.name = name;
  await journal.update(updates);
  return journal;
}

/**
 * Build a JournalEntryPage payload of type "text".
 *
 * @param {Object} opts
 * @param {string}  opts.name
 * @param {string}  opts.html
 * @param {boolean} [opts.gmOnly]   If true, restrict ownership to GM users.
 */
export function buildTextPage({ name, html, gmOnly = false }) {
  const page = {
    name,
    type: "text",
    text: { content: html ?? "", format: 1 /* HTML */ },
  };
  if (gmOnly) {
    page.ownership = { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE };
  }
  return page;
}
