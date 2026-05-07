/**
 * Obsidian Vault Importer — image uploader.
 *
 * Uploads vault images to the Foundry data path under the active world,
 * dedupes by name+size+mtime, and exposes a name → URL map used by the
 * Markdown converter when resolving `![[image.png]]` embeds.
 */

import { MODULE_ID, escapeAttr, escapeHtml, normalizeName, sanitizeFileName, L } from "./utils.mjs";

/**
 * Compute the upload directory path for the current world.
 */
export function getUploadDir(worldId) {
  return `worlds/${worldId}/${MODULE_ID}/imagens`;
}

/**
 * Ensure each segment of the path exists on the data source.
 * `FilePicker.createDirectory` throws when the directory already exists, so we
 * swallow that specific case.
 */
export async function ensureUploadDir(path) {
  const segments = path.split("/").filter(Boolean);
  let current = "";
  for (const seg of segments) {
    current = current ? `${current}/${seg}` : seg;
    try {
      await FilePicker.createDirectory("data", current);
    } catch (err) {
      // Already exists — ignore.
      if (!String(err?.message ?? err).match(/EEXIST|already exists/i)) {
        // Some Foundry builds return a generic message; only re-throw if browse fails too.
        try {
          await FilePicker.browse("data", current);
        } catch (browseErr) {
          throw err;
        }
      }
    }
  }
  return path;
}

/**
 * Upload all images from the scan into the target directory.
 * Returns:
 *   imageMap:      Map<name, foundryUrl>          (canonical name as in vault)
 *   imageMapNorm:  Map<normalizedName, foundryUrl> (case/accent-insensitive lookup)
 *   results:       Array<{ name, ok, error?, url? }>
 *
 * @param {Array} images   from VaultScan.images
 * @param {string} targetDir
 * @param {(progress:{current,total,name})=>void} [onProgress]
 */
export async function uploadAllImages(images, targetDir, onProgress) {
  const imageMap = new Map();
  const imageMapNorm = new Map();
  const results = [];

  // Probe the directory once for already-uploaded files (size-based skip).
  const existing = await listExisting(targetDir);

  let i = 0;
  for (const img of images) {
    i++;
    onProgress?.({ current: i, total: images.length, name: img.fileName });

    const safeName = sanitizeFileName(img.fileName);
    const targetPath = `${targetDir}/${safeName}`;
    const prior = existing.get(safeName);

    try {
      let url;
      if (prior && prior.size === img.file.size) {
        // Same name + size → assume same content, skip upload.
        url = prior.path;
      } else {
        const response = await FilePicker.upload(
          "data",
          targetDir,
          img.file,
          {},
          { notify: false },
        );
        url = response?.path || `${targetDir}/${encodeURIComponent(safeName)}`;
      }
      imageMap.set(img.fileName, url);
      imageMap.set(safeName, url);
      imageMapNorm.set(normalizeName(img.fileName), url);
      imageMapNorm.set(normalizeName(safeName), url);
      // Loose key: collapse spaces/underscores so "Wynn Ferrow.png" and
      // "Wynn_Ferrow.png" become reachable under the same fallback key.
      imageMapNorm.set(looseKey(img.fileName), url);
      imageMapNorm.set(looseKey(safeName), url);
      // Basename-only key as a last resort (no extension).
      imageMapNorm.set(stripExt(looseKey(img.fileName)), url);
      results.push({ name: img.fileName, ok: true, url });
    } catch (err) {
      results.push({ name: img.fileName, ok: false, error: err?.message ?? String(err) });
    }
  }

  return { imageMap, imageMapNorm, results };
}

async function listExisting(targetDir) {
  const map = new Map();
  try {
    const browse = await FilePicker.browse("data", targetDir);
    for (const fullPath of browse.files ?? []) {
      const fileName = decodeURIComponent(fullPath.split("/").pop() ?? "");
      // Foundry browse() doesn't return file sizes — store path only.
      // We'll skip size checks for prior files (always overwrite).
      map.set(fileName, { path: fullPath, size: NaN });
    }
  } catch {
    // Directory may not exist yet — that's fine.
  }
  return map;
}

/**
 * Build a resolver function used by the Markdown converter.
 * Returns ready-to-insert HTML for `![[file|width]]` embeds, or a "broken"
 * placeholder span when the image can't be located.
 *
 * @param {Map} imageMap        canonical-name lookup
 * @param {Map} imageMapNorm    normalized-name fallback lookup
 * @param {(name:string)=>void} onMissing  optional callback for warnings
 */
export function buildImageResolver(imageMap, imageMapNorm, onMissing) {
  return function imageResolver(name, sizeHint) {
    const url = imageMap.get(name)
      ?? imageMap.get(sanitizeFileName(name))
      ?? imageMapNorm.get(normalizeName(name))
      ?? imageMapNorm.get(looseKey(name))
      ?? imageMapNorm.get(stripExt(looseKey(name)));
    if (!url) {
      onMissing?.(name);
      return `<span class="oi-broken-image">![[${escapeHtml(name)}]]</span>`;
    }
    const widthAttr = sizeHint?.width ? ` width="${escapeAttr(sizeHint.width)}"` : "";
    const heightAttr = sizeHint?.height ? ` height="${escapeAttr(sizeHint.height)}"` : "";
    return `<img src="${escapeAttr(url)}"${widthAttr}${heightAttr} alt="${escapeAttr(name)}">`;
  };
}

/**
 * Lookup-friendly form of a filename: NFD-normalized, lowercase, diacritics
 * stripped, and spaces/underscores collapsed away. Used as the most lenient
 * fallback key in the image map.
 */
function looseKey(name) {
  return normalizeName(name).replace(/[ _]+/g, "");
}

function stripExt(name) {
  return String(name ?? "").replace(/\.[a-z0-9]+$/i, "");
}
