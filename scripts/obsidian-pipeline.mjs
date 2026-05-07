/**
 * Obsidian Vault Importer — pipeline orchestrator.
 *
 * Drives the full import in well-defined phases so the wizard's progress UI
 * stays in sync with the work being done. All Foundry document mutations live
 * here; the converter, scanner, and resolvers stay free of side effects.
 *
 *   Phase A — read MDs and parse frontmatter, build nameIndex
 *   Phase B — upload images (optional)
 *   Phase C — create/cache the folder hierarchy
 *   Phase D — convert each MD and create/update its journal
 *   Phase E — substitute wikilink placeholders with real UUIDs
 */

import { MODULE_ID, readFileAsText, posixPath, displayPath, L, yieldToBrowser } from "./utils.mjs";
import { parseFrontmatter } from "./frontmatter-parser.mjs";
import { convertMarkdown } from "./markdown-converter.mjs";
import { evaluateDataview } from "./dataview-interpreter.mjs";
import { buildFolderCache } from "./folder-builder.mjs";
import { ensureUploadDir, getUploadDir, uploadAllImages, buildImageResolver } from "./image-uploader.mjs";
import {
  buildNameIndex,
  placeholderResolver,
  resolveAllPlaceholders,
} from "./wikilink-resolver.mjs";
import {
  findJournalBySourcePath,
  buildFlags,
  createJournal,
  updateJournal,
  buildTextPage,
} from "./journal-writer.mjs";

const BATCH_SIZE = 5;

/**
 * @typedef {Object} ImportOptions
 * @property {string}  rootFolderName
 * @property {boolean} overwrite
 * @property {boolean} importImages
 * @property {boolean} gmSecretsAsHidden
 * @property {boolean} includeFrontmatterHeader
 * @property {string}  ambiguityStrategy
 * @property {Set<string>|string[]} selectedFolders
 *
 * @typedef {Object} ImportResults
 * @property {number}   created
 * @property {number}   updated
 * @property {number}   skipped
 * @property {number}   failed
 * @property {Array}    items     [{ name, sourcePath, status, error? }]
 * @property {Array}    warnings  [{ kind, target?, source?, name?, error? }]
 */

/**
 * Execute the import.
 *
 * @param {Object} scan         from vault-scanner.scanFiles()
 * @param {ImportOptions} options
 * @param {(progress:{phase,current,total,message?}) => void} [onProgress]
 * @returns {Promise<ImportResults>}
 */
export async function runImport(scan, options, onProgress = () => {}) {
  const results = {
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    items: [],
    warnings: [],
  };

  const selectedFolders = new Set(options.selectedFolders ?? []);
  const inSelection = (folderPath) => {
    if (selectedFolders.size === 0) return true;
    if (selectedFolders.has(folderPath)) return true;
    for (const sel of selectedFolders) {
      if (sel && (folderPath === sel || folderPath.startsWith(sel + "/"))) {
        return true;
      }
    }
    return false;
  };

  const mdsToImport = scan.mds.filter(m => inSelection(m.folderPath));
  // Images come from ANY folder of the vault (e.g. an "Imagens/" sibling),
  // since notes reference them regardless of where they live. The folder
  // selection only controls which MDs become journals — the per-image control
  // is the importImages toggle.
  const imagesToImport = options.importImages ? scan.images : [];

  // -----------------------------------------------------------------
  // Phase A — read + parse + index
  // -----------------------------------------------------------------
  onProgress({ phase: "reading", current: 0, total: mdsToImport.length });
  const parsedMds = [];
  let i = 0;
  for (const md of mdsToImport) {
    i++;
    try {
      const raw = await readFileAsText(md.file);
      const { frontmatter, body, error } = parseFrontmatter(raw);
      if (error) {
        results.warnings.push({
          kind: "invalidFrontmatter",
          source: md.relativePath,
          error,
        });
      }
      parsedMds.push({
        sourcePath: md.relativePath,
        baseName: md.baseName,
        folderPath: md.folderPath,
        frontmatter,
        body,
        mtime: md.file.lastModified ?? null,
      });
    } catch (err) {
      results.failed++;
      results.items.push({
        name: md.baseName,
        sourcePath: md.relativePath,
        status: "failed",
        error: err?.message ?? String(err),
      });
    }
    onProgress({ phase: "reading", current: i, total: mdsToImport.length });
    if (i % BATCH_SIZE === 0) await yieldToBrowser();
  }

  const nameIndex = buildNameIndex(parsedMds);

  // -----------------------------------------------------------------
  // Phase B — upload images (optional)
  // -----------------------------------------------------------------
  let imageMap = new Map();
  let imageMapNorm = new Map();
  if (imagesToImport.length) {
    const targetDir = getUploadDir(game.world.id);
    onProgress({ phase: "images", current: 0, total: imagesToImport.length });
    await ensureUploadDir(targetDir);
    const upload = await uploadAllImages(imagesToImport, targetDir, (p) =>
      onProgress({ phase: "images", current: p.current, total: p.total, message: p.name }),
    );
    imageMap = upload.imageMap;
    imageMapNorm = upload.imageMapNorm;
    for (const r of upload.results) {
      if (!r.ok) {
        results.warnings.push({
          kind: "uploadFailed",
          name: r.name,
          error: r.error,
        });
      }
    }
  }

  // -----------------------------------------------------------------
  // Phase C — folder hierarchy
  // -----------------------------------------------------------------
  onProgress({ phase: "folders", current: 0, total: 1 });
  const folderPaths = new Set(parsedMds.map(m => m.folderPath));
  const folderCache = await buildFolderCache(options.rootFolderName, folderPaths);
  onProgress({ phase: "folders", current: 1, total: 1 });

  // -----------------------------------------------------------------
  // Phase D — convert + create/update each journal
  // -----------------------------------------------------------------
  onProgress({ phase: "journals", current: 0, total: parsedMds.length });

  const imageResolver = buildImageResolver(imageMap, imageMapNorm, (name) => {
    results.warnings.push({ kind: "brokenImage", name });
  });

  const journalsBySourcePath = new Map();
  const plannedJournalIds = new Map();

  let j = 0;
  for (const md of parsedMds) {
    j++;
    try {
      const ctx = {
        sourcePath: md.sourcePath,
        frontmatter: md.frontmatter,
        wikilinkResolver: placeholderResolver,
        imageResolver: (name, sizeHint) =>
          imageResolverWithSourceContext(imageResolver, name, sizeHint, md.sourcePath, results),
        dataviewExecutor: (queryText) =>
          evaluateDataview(queryText, parsedMds, placeholderResolver),
        options: {
          gmSecretsAsHidden: options.gmSecretsAsHidden,
          includeFrontmatterHeader: options.includeFrontmatterHeader,
        },
        warnings: [],
        secretBlocks: [],
      };

      const { html, secretBlocks } = convertMarkdown(md.body, ctx);

      // Promote per-file warnings to top-level results (with source context).
      for (const w of ctx.warnings) {
        results.warnings.push({ ...w, source: md.sourcePath });
      }

      const pages = [
        buildTextPage({ name: md.baseName, html, gmOnly: false }),
      ];
      const secretLabel = L("OBSIDIAN_IMPORTER.Pages.Secret");
      const secretCount = secretBlocks.length;
      let secretIdx = 0;
      for (const block of secretBlocks) {
        secretIdx++;
        const pageName = buildSecretPageName(block, secretLabel, secretIdx, secretCount);
        pages.push(buildTextPage({
          name: pageName.slice(0, 200),
          html: block.html,
          gmOnly: true,
        }));
      }

      const flags = buildFlags({
        sourcePath: md.sourcePath,
        sourceMtime: md.mtime,
        frontmatter: md.frontmatter,
      });

      const folderId = folderCache.get(md.folderPath)?.id ?? folderCache.get("")?.id;
      const existing = findJournalBySourcePath(md.sourcePath);

      let journal;
      if (existing && options.overwrite) {
        journal = await updateJournal(existing, { name: md.baseName, pages, flags });
        results.updated++;
        results.items.push({ name: md.baseName, sourcePath: md.sourcePath, status: "updated" });
      } else if (existing && !options.overwrite) {
        journal = existing;
        results.skipped++;
        results.items.push({ name: md.baseName, sourcePath: md.sourcePath, status: "skipped" });
        results.warnings.push({ kind: "skippedExisting", source: md.sourcePath });
      } else {
        journal = await createJournal({ name: md.baseName, folderId, pages, flags });
        results.created++;
        results.items.push({ name: md.baseName, sourcePath: md.sourcePath, status: "created" });
      }

      if (journal) {
        journalsBySourcePath.set(md.sourcePath, journal);
        plannedJournalIds.set(md.sourcePath, journal.id);
      }
    } catch (err) {
      results.failed++;
      results.items.push({
        name: md.baseName,
        sourcePath: md.sourcePath,
        status: "failed",
        error: err?.message ?? String(err),
      });
      console.error(`[${MODULE_ID}] failed to import ${md.sourcePath}:`, err);
    }
    onProgress({ phase: "journals", current: j, total: parsedMds.length });
    if (j % BATCH_SIZE === 0) await yieldToBrowser();
  }

  // -----------------------------------------------------------------
  // Phase E — wikilink resolution (substitute placeholders)
  // -----------------------------------------------------------------
  onProgress({ phase: "wikilinks", current: 0, total: journalsBySourcePath.size });
  let k = 0;
  await resolveAllPlaceholders(
    journalsBySourcePath,
    plannedJournalIds,
    nameIndex,
    {
      ambiguityStrategy: options.ambiguityStrategy,
      onWarning: (w) => {
        // Avoid duplicating block-ref warnings if we hit them per-page.
        results.warnings.push(w);
      },
    },
  );
  // We can't easily get fine-grained progress from the helper, so jump to done.
  onProgress({ phase: "wikilinks", current: journalsBySourcePath.size, total: journalsBySourcePath.size });

  onProgress({ phase: "done", current: 1, total: 1 });
  return results;
}

// =========================================================================
// Helpers
// =========================================================================

/**
 * Choose the best page name for a secret callout.
 *
 * Order of preference:
 *   1. The callout's title, when it carries real content (not just "🔒" / "Segredo")
 *   2. A numbered fallback with a content preview from the body
 *   3. Bare "🔒 Segredo do GM" when neither title nor preview is available
 */
function buildSecretPageName(block, secretLabel, idx, total) {
  const titleClean = String(block.title ?? "").replace(/^🔒\s*/, "").trim();
  const isGenericTitle = !titleClean
    || /^segredo$/i.test(titleClean)
    || /^secret$/i.test(titleClean)
    || /^gm[- ]?only$/i.test(titleClean);

  if (!isGenericTitle) {
    return `🔒 ${titleClean}`;
  }
  const numberPart = total > 1 ? ` ${idx}` : "";
  const previewPart = block.preview ? ` — ${block.preview}` : "";
  return `${secretLabel}${numberPart}${previewPart}`;
}

function imageResolverWithSourceContext(resolver, name, sizeHint, sourcePath, results) {
  const html = resolver(name, sizeHint);
  // The resolver already pushed a missing warning; just attach source context.
  if (html.includes("oi-broken-image")) {
    const last = results.warnings[results.warnings.length - 1];
    if (last && last.kind === "brokenImage" && !last.source) {
      last.source = sourcePath;
    }
  }
  return html;
}
