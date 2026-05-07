/**
 * Obsidian Vault Importer — vault scanner.
 *
 * Reads a FileList delivered by an <input webkitdirectory> picker and
 * categorizes entries into Markdown notes, image assets, and ignored files.
 * Returns a summary used by the wizard's preview step.
 */

import { posixPath, splitPath } from "./utils.mjs";

const MD_RE = /\.md$/i;
const IMG_RE = /\.(png|jpe?g|webp|gif|svg)$/i;

// Vault internals and dotfiles to ignore by default.
const IGNORE_RE = /(?:^|\/)\.[^/]+(?:\/|$)/;

// Folders that we want to include in the scan but UNCHECK by default in the UI.
const DEFAULT_UNCHECKED_FOLDERS = ["Templates"];

/**
 * @typedef {Object} VaultMd
 * @property {File}   file
 * @property {string} relativePath  Posix-form, vault-relative path
 * @property {string} folderPath    Folder portion (no filename)
 * @property {string} fileName      e.g. "Vorondir Thorngage.md"
 * @property {string} baseName      e.g. "Vorondir Thorngage"
 *
 * @typedef {Object} VaultImg
 * @property {File}   file
 * @property {string} relativePath
 * @property {string} folderPath
 * @property {string} fileName
 * @property {string} ext           ".png" / ".jpg" / …
 *
 * @typedef {Object} VaultScan
 * @property {string}                 rootName  Top-level vault folder name
 * @property {VaultMd[]}              mds
 * @property {VaultImg[]}             images
 * @property {Map<string,FolderInfo>} folders   key = folder path relative to root
 * @property {string[]}               ignored   relative paths that were skipped
 *
 * @typedef {Object} FolderInfo
 * @property {string}  path           "01 - Reinos" or "01 - Reinos/Sub"
 * @property {number}  mdCount
 * @property {number}  imgCount
 * @property {boolean} defaultSelected
 */

/**
 * Scan a FileList from a webkitdirectory input.
 * @param {FileList|File[]} fileList
 * @returns {VaultScan}
 */
export function scanFiles(fileList) {
  const files = Array.from(fileList ?? []);
  const mds = [];
  const images = [];
  const ignored = [];
  const folders = new Map();

  let rootName = "";
  if (files.length > 0) {
    const first = posixPath(files[0].webkitRelativePath || files[0].name);
    rootName = first.split("/")[0] || "";
  }

  for (const file of files) {
    const fullRelative = posixPath(file.webkitRelativePath || file.name);
    // Drop the leading vault folder so paths are relative to root.
    const rel = stripRoot(fullRelative, rootName);

    if (IGNORE_RE.test("/" + rel)) {
      ignored.push(rel);
      continue;
    }

    const { folder: folderPath, fileName, baseName, ext } = splitPath(rel);

    if (MD_RE.test(fileName)) {
      mds.push({ file, relativePath: rel, folderPath, fileName, baseName });
      bumpFolder(folders, folderPath, "mdCount");
    } else if (IMG_RE.test(fileName)) {
      images.push({ file, relativePath: rel, folderPath, fileName, ext });
      bumpFolder(folders, folderPath, "imgCount");
    } else {
      ignored.push(rel);
    }
  }

  // Mark folders as default-unchecked when their last segment matches.
  for (const info of folders.values()) {
    const last = info.path.split("/").pop() ?? "";
    info.defaultSelected = !DEFAULT_UNCHECKED_FOLDERS.includes(last);
  }

  return { rootName, mds, images, folders, ignored };
}

function stripRoot(rel, rootName) {
  if (!rootName) return rel;
  const prefix = rootName + "/";
  return rel.startsWith(prefix) ? rel.slice(prefix.length) : rel;
}

function bumpFolder(folders, folderPath, key) {
  let info = folders.get(folderPath);
  if (!info) {
    info = { path: folderPath, mdCount: 0, imgCount: 0, defaultSelected: true };
    folders.set(folderPath, info);
  }
  info[key]++;
}

/**
 * Returns folders sorted by path for predictable display.
 */
export function sortedFolders(scan) {
  return [...scan.folders.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Filter scan to only include mds/images whose folderPath is in `selectedFolders`.
 * Returns a shallow-copied subset (does not mutate the original scan).
 */
export function filterScanByFolders(scan, selectedFolders) {
  const set = new Set(selectedFolders);
  const inSelection = (folderPath) => {
    if (set.has(folderPath)) return true;
    // Also include child folders of any selected ancestor.
    for (const sel of set) {
      if (sel && (folderPath === sel || folderPath.startsWith(sel + "/"))) return true;
    }
    return false;
  };
  return {
    rootName: scan.rootName,
    mds: scan.mds.filter(m => inSelection(m.folderPath)),
    images: scan.images.filter(i => inSelection(i.folderPath)),
    folders: scan.folders,
    ignored: scan.ignored,
  };
}
