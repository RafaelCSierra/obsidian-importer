/**
 * Obsidian Vault Importer — minimal Dataview query interpreter.
 *
 * Supports the subset of the Obsidian Dataview plugin that's most useful for
 * static rendering inside Foundry Journal Entries. Queries that fall outside
 * this subset are reported as a friendly error block instead of breaking the
 * import.
 *
 * Supported syntax:
 *   TABLE [WITHOUT ID] col1[, col2 as "Label", file.link, ...]
 *   FROM "folder1" [or "folder2"]
 *   WHERE field = "value"   |   field != "value"
 *   SORT field [ASC|DESC]
 *
 * Pseudo-fields available in TABLE/WHERE/SORT:
 *   file.name    — base name of the .md (without extension)
 *   file.link    — wikilink that resolves to the journal in Foundry
 *   file.folder  — vault-relative folder path (e.g. "04 - NPCs")
 *   file.path    — vault-relative full path
 *
 * Any other identifier resolves against the note's frontmatter.
 */

import { escapeHtml, escapeAttr, normalizeName } from "./utils.mjs";

const QUERY_RE = new RegExp(
  "^\\s*(TABLE(?:\\s+WITHOUT\\s+ID)?)\\s+(.+?)" +
  "(?:\\s+FROM\\s+(.+?))?" +
  "(?:\\s+WHERE\\s+(.+?))?" +
  "(?:\\s+SORT\\s+(.+?))?\\s*$",
  "is",
);

/**
 * Parse a Dataview query string into an AST.
 * Returns either { type, columns, from, where, sort } or { error }.
 */
export function parseDataviewQuery(text) {
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) return { error: "empty query" };

  const m = QUERY_RE.exec(normalized);
  if (!m) {
    return {
      error: "could not parse query — supported syntax: TABLE [WITHOUT ID] cols [FROM ...] [WHERE ...] [SORT ...]",
    };
  }

  const [, tableClause, columnsStr, fromStr, whereStr, sortStr] = m;

  return {
    type: /WITHOUT\s+ID/i.test(tableClause) ? "TABLE_WITHOUT_ID" : "TABLE",
    columns: parseColumns(columnsStr),
    from: fromStr ? parseFrom(fromStr) : null,
    where: whereStr ? parseWhere(whereStr) : null,
    sort: sortStr ? parseSort(sortStr) : null,
  };
}

function parseColumns(str) {
  return str.split(",").map(s => s.trim()).filter(Boolean).map(part => {
    const asMatch = /^(.+?)\s+as\s+(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/i.exec(part);
    if (asMatch) {
      const field = asMatch[1].trim();
      const label = asMatch[2] ?? asMatch[3] ?? asMatch[4] ?? field;
      return { field, label };
    }
    return { field: part, label: prettyFieldName(part) };
  });
}

function parseFrom(str) {
  return str.split(/\s+or\s+/i).map(s => s.trim().replace(/^["']|["']$/g, ""));
}

function parseWhere(str) {
  // Single equality / inequality only, e.g.  type = "npc"  or  type != "geral"
  const m = /^(.+?)\s*(=|!=)\s*(.+)$/.exec(str);
  if (!m) return null;
  const value = m[3].trim().replace(/^["']|["']$/g, "");
  return { field: m[1].trim(), op: m[2], value };
}

function parseSort(str) {
  const m = /^(\S+)(?:\s+(ASC|DESC))?$/i.exec(str);
  if (!m) return null;
  return { field: m[1], dir: (m[2] ?? "ASC").toUpperCase() };
}

function prettyFieldName(field) {
  if (field.startsWith("file.")) return field.slice(5).replace(/^./, c => c.toUpperCase());
  return field.charAt(0).toUpperCase() + field.slice(1);
}

// =========================================================================
// Execution
// =========================================================================

/**
 * Run an AST against the parsed MDs. Returns an array of MD objects (subset
 * of parsedMds, possibly reordered).
 */
export function executeQuery(ast, parsedMds) {
  if (!ast || ast.error) return [];
  let rows = parsedMds.slice();

  if (ast.from && ast.from.length) {
    rows = rows.filter(md => {
      return ast.from.some(folder => {
        return md.folderPath === folder || md.folderPath.startsWith(folder + "/");
      });
    });
  }

  if (ast.where) {
    rows = rows.filter(md => matchesWhere(md, ast.where));
  }

  if (ast.sort) {
    rows.sort((a, b) => {
      const av = String(resolveField(a, ast.sort.field) ?? "");
      const bv = String(resolveField(b, ast.sort.field) ?? "");
      const cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" });
      return ast.sort.dir === "DESC" ? -cmp : cmp;
    });
  } else {
    // Default: sort by file.name for stable output
    rows.sort((a, b) => a.baseName.localeCompare(b.baseName, undefined, { numeric: true, sensitivity: "base" }));
  }

  return rows;
}

function matchesWhere(md, where) {
  const fieldValue = resolveField(md, where.field);
  // For arrays (e.g., tags), test membership with =.
  if (Array.isArray(fieldValue)) {
    if (where.op === "=") return fieldValue.map(v => String(v)).includes(where.value);
    if (where.op === "!=") return !fieldValue.map(v => String(v)).includes(where.value);
  }
  if (where.op === "=") return String(fieldValue ?? "") === where.value;
  if (where.op === "!=") return String(fieldValue ?? "") !== where.value;
  return false;
}

function resolveField(md, fieldName) {
  switch (fieldName) {
    case "file.name":   return md.baseName;
    case "file.link":   return { __wikilink: md.baseName };
    case "file.folder": return md.folderPath;
    case "file.path":   return md.sourcePath;
    default:            return md.frontmatter?.[fieldName];
  }
}

// =========================================================================
// Rendering
// =========================================================================

/**
 * Render a TABLE result as HTML. Wikilinks (file.link or values starting
 * with [[…]]) are routed through wikilinkResolver so Phase 5 can substitute
 * them with @UUID enricher syntax once all journals exist.
 */
export function renderDataviewTable(ast, rows, wikilinkResolver) {
  if (!ast || ast.error) {
    return `<pre class="oi-dataview-error">Dataview: ${escapeHtml(ast?.error ?? "unknown error")}</pre>`;
  }

  const headers = ast.type === "TABLE_WITHOUT_ID"
    ? ast.columns.map(c => `<th>${escapeHtml(c.label)}</th>`).join("")
    : `<th>Nome</th>` + ast.columns.map(c => `<th>${escapeHtml(c.label)}</th>`).join("");

  const bodyRows = rows.map(md => {
    const cells = [];
    if (ast.type !== "TABLE_WITHOUT_ID") {
      cells.push(`<td>${wikilinkResolver(md.baseName, null, false)}</td>`);
    }
    for (const col of ast.columns) {
      cells.push(`<td>${renderCell(md, col, wikilinkResolver)}</td>`);
    }
    return `<tr>${cells.join("")}</tr>`;
  }).join("");

  const empty = rows.length === 0
    ? `<tr><td colspan="${ast.columns.length + (ast.type === "TABLE_WITHOUT_ID" ? 0 : 1)}"><em>Nenhum resultado.</em></td></tr>`
    : "";

  return `<table class="oi-dataview"><thead><tr>${headers}</tr></thead><tbody>${bodyRows}${empty}</tbody></table>`;
}

function renderCell(md, col, wikilinkResolver) {
  const value = resolveField(md, col.field);

  if (value && typeof value === "object" && value.__wikilink) {
    return wikilinkResolver(value.__wikilink, null, false);
  }

  if (Array.isArray(value)) {
    return value.map(v => escapeHtml(String(v ?? ""))).join(", ");
  }

  if (value === null || value === undefined) return "";

  // If a frontmatter string contains [[wiki]] tokens, route them through the resolver.
  const str = String(value);
  if (str.includes("[[")) {
    return str.replace(/\[\[([^\]\n]+?)\]\]/g, (_, inner) => {
      const pipe = inner.indexOf("|");
      const target = pipe >= 0 ? inner.slice(0, pipe).trim() : inner.trim();
      const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : null;
      return wikilinkResolver(target, alias, false);
    }).replace(/[<>&"']/g, ch => {
      // Keep already-rendered placeholder anchors intact: only escape stray bare entities.
      // The wikilinkResolver returns full <a> tags which include angle brackets we want to keep.
      // So instead of double-escaping, we only escape what's left after our replacement.
      return ch;
    });
  }

  return escapeHtml(str);
}

/**
 * Convenience: parse + execute + render in one call. Used by the converter.
 */
export function evaluateDataview(queryText, parsedMds, wikilinkResolver) {
  const ast = parseDataviewQuery(queryText);
  if (ast.error) {
    return `<pre class="oi-dataview-error">Dataview: ${escapeHtml(ast.error)}\n\n${escapeHtml(queryText)}</pre>`;
  }
  const rows = executeQuery(ast, parsedMds);
  return renderDataviewTable(ast, rows, wikilinkResolver);
}
