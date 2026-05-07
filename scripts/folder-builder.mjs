/**
 * Obsidian Vault Importer — folder builder.
 *
 * Mirrors the vault directory hierarchy as Foundry JournalEntry folders.
 * Caches lookups per import run so we don't make redundant world queries.
 */

const FOLDER_TYPE = "JournalEntry";

/**
 * Find or create a single folder by name under a given parent.
 */
export async function findOrCreateFolder(name, parentId = null) {
  const existing = game.folders.find(f =>
    f.type === FOLDER_TYPE
    && f.name === name
    && (f.folder?.id ?? null) === (parentId ?? null)
  );
  if (existing) return existing;
  return Folder.create({
    name,
    type: FOLDER_TYPE,
    folder: parentId ?? undefined,
  });
}

/**
 * Walk a list of segments creating each missing folder along the way.
 * Returns the leaf folder.
 */
export async function findOrCreateHierarchy(segments) {
  let parent = null;
  for (const seg of segments) {
    if (!seg) continue;
    parent = await findOrCreateFolder(seg, parent?.id ?? null);
  }
  return parent;
}

/**
 * Build a per-import folder cache keyed by the relative path (vault-relative
 * folder under the chosen Foundry root). Empty path returns the root folder.
 *
 * Usage:
 *   const cache = await buildFolderCache(rootName, scan.folders);
 *   const f = cache.get("04 - NPCs");
 */
export async function buildFolderCache(rootName, folderPaths) {
  const cache = new Map();
  const root = await findOrCreateHierarchy([rootName]);
  cache.set("", root);

  // Sort so parents are created first.
  const sorted = [...folderPaths].sort((a, b) => a.localeCompare(b));
  for (const path of sorted) {
    if (!path || cache.has(path)) continue;
    const segments = path.split("/").filter(Boolean);
    const folder = await findOrCreateHierarchy([rootName, ...segments]);
    cache.set(path, folder);
  }
  return cache;
}
