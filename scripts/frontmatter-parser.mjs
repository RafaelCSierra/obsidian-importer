/**
 * Obsidian Vault Importer — minimal YAML frontmatter parser.
 *
 * Handles the subset of YAML used in real Obsidian vaults:
 *   - scalar strings (quoted or bare)
 *   - booleans (true/false), numbers, null
 *   - flow-style lists: tags: [npc, lomia]
 *   - block-style lists:
 *       tags:
 *         - npc
 *         - lomia
 *   - nested keys (one level — rare in vault frontmatter)
 *
 * Tolerant: on any parse error, returns { frontmatter: {}, body: rawMd, error }.
 */

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Split a markdown file into { frontmatter, body, error? }.
 */
export function parseFrontmatter(rawMd) {
  if (typeof rawMd !== "string") {
    return { frontmatter: {}, body: "", error: "input not a string" };
  }
  const match = rawMd.match(FRONTMATTER_RE);
  if (!match) return { frontmatter: {}, body: rawMd };

  const yamlText = match[1];
  const body = rawMd.slice(match[0].length);

  try {
    const frontmatter = parseYaml(yamlText);
    return { frontmatter, body };
  } catch (err) {
    return { frontmatter: {}, body, error: err.message };
  }
}

/**
 * Tiny YAML parser supporting the subset described above.
 * Not general-purpose — do not extend without tests against the real vault.
 */
function parseYaml(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const result = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip blank lines and full-line comments
    if (!line.trim() || line.trim().startsWith("#")) {
      i++;
      continue;
    }

    // Top-level keys must have no leading whitespace.
    if (/^\s/.test(line)) {
      throw new Error(`Unexpected indentation at line ${i + 1}`);
    }

    const colon = line.indexOf(":");
    if (colon < 0) throw new Error(`Missing ':' at line ${i + 1}: ${line}`);

    const key = line.slice(0, colon).trim();
    const rest = line.slice(colon + 1).trim();

    if (rest === "") {
      // Possible block list: peek next lines for "  - …"
      const items = [];
      let j = i + 1;
      while (j < lines.length && /^\s+-\s*/.test(lines[j])) {
        const itemValue = lines[j].replace(/^\s+-\s*/, "");
        items.push(parseScalar(itemValue));
        j++;
      }
      // No items after key → empty value
      result[key] = items.length ? items : null;
      i = j;
    } else if (rest.startsWith("[") && rest.endsWith("]")) {
      // Flow list
      result[key] = parseFlowList(rest);
      i++;
    } else if (rest.startsWith("{") && rest.endsWith("}")) {
      // Flow mapping (rare; fallback to raw string)
      result[key] = rest;
      i++;
    } else {
      result[key] = parseScalar(rest);
      i++;
    }
  }

  return result;
}

function parseFlowList(text) {
  const inner = text.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let buf = "";
  let inQuote = null;
  for (const ch of inner) {
    if (inQuote) {
      buf += ch;
      if (ch === inQuote) inQuote = null;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
      buf += ch;
    } else if (ch === ",") {
      items.push(parseScalar(buf.trim()));
      buf = "";
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) items.push(parseScalar(buf.trim()));
  return items;
}

function parseScalar(text) {
  const t = String(text ?? "").trim();
  if (t === "" || t === "null" || t === "~") return null;
  if (t === "true") return true;
  if (t === "false") return false;

  // Quoted strings
  if ((t.startsWith('"') && t.endsWith('"')) ||
      (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }

  // Numbers
  if (/^-?\d+$/.test(t)) return parseInt(t, 10);
  if (/^-?\d+\.\d+$/.test(t)) return parseFloat(t);

  // Strip trailing inline comment ( # comment ) only if preceded by space.
  // Be conservative: keep the value as-is if it contains "#" surrounded by content,
  // because Obsidian frontmatter sometimes embeds emojis or hex colors.
  return t;
}
