/**
 * Obsidian Vault Importer — Markdown → HTML converter.
 *
 * Built on top of `marked` v12 with three custom extensions:
 *   - obsidianEmbed   ![[file.png|width]]   (must run before wikilink)
 *   - obsidianWikilink [[Page]] / [[Page|Alias]] / [[Page#Section]]
 *   - obsidianCallout  > [!type]± Title  (block, recursive)
 *
 * The converter is pure — it doesn't touch the Foundry Document APIs.
 * Resolution of wikilinks/embeds happens via callbacks on `ctx`.
 */

import { Marked } from "./lib/marked.esm.js";
import { renderCallout, isSecretCallout, secretBlockId } from "./callout-renderer.mjs";
import { escapeAttr, escapeHtml } from "./utils.mjs";

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;

/**
 * Convert raw Markdown (without frontmatter) to HTML.
 *
 * @param {string} rawMd
 * @param {Object} ctx
 * @param {string} ctx.sourcePath
 * @param {Object} [ctx.frontmatter]
 * @param {Function} ctx.wikilinkResolver  (target, alias, isEmbed) => string HTML
 * @param {Function} ctx.imageResolver     (name, sizeHint) => string HTML
 * @param {Object} [ctx.options]
 * @param {boolean} [ctx.options.gmSecretsAsHidden]
 * @param {boolean} [ctx.options.includeFrontmatterHeader]
 * @param {Array}   [ctx.warnings]
 * @param {Array}   [ctx.secretBlocks]
 *
 * @returns {{ html: string, secretBlocks: Array, warnings: Array }}
 */
export function convertMarkdown(rawMd, ctx) {
  ctx.warnings = ctx.warnings ?? [];
  ctx.secretBlocks = ctx.secretBlocks ?? [];

  const body = preprocess(rawMd);

  // Per-call instance — extensions close over `ctx` so we don't want global state.
  const md = new Marked();
  md.setOptions({ gfm: true, breaks: false, pedantic: false });
  md.use({
    extensions: [
      buildEmbedExtension(ctx),
      buildWikilinkExtension(ctx),
      buildCalloutExtension(ctx),
      buildDataviewExtension(ctx),
    ],
  });

  let html = md.parse(body);

  if (ctx.options?.includeFrontmatterHeader) {
    html = renderFrontmatterHeader(ctx.frontmatter) + html;
  }

  html = sanitizeHtml(html);

  return {
    html,
    secretBlocks: ctx.secretBlocks,
    warnings: ctx.warnings,
  };
}

// =========================================================================
// Pre-processing
// =========================================================================

function preprocess(md) {
  return String(md ?? "")
    .replace(/^﻿/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

// =========================================================================
// Marked extensions
// =========================================================================

function buildEmbedExtension(ctx) {
  return {
    name: "obsidianEmbed",
    level: "inline",
    start(src) {
      const i = src.indexOf("![[");
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const match = /^!\[\[([^\]\n]+?)\]\]/.exec(src);
      if (!match) return undefined;

      const inner = match[1];
      const pipe = inner.indexOf("|");
      const nameRaw = pipe >= 0 ? inner.slice(0, pipe).trim() : inner.trim();
      const sizeStr = pipe >= 0 ? inner.slice(pipe + 1).trim() : "";

      let width = null, height = null;
      if (sizeStr) {
        const m = /^(\d+)(?:x(\d+))?$/.exec(sizeStr);
        if (m) {
          width = m[1];
          height = m[2] ?? null;
        }
      }

      return {
        type: "obsidianEmbed",
        raw: match[0],
        name: nameRaw,
        isImage: IMAGE_EXT_RE.test(nameRaw),
        width,
        height,
      };
    },
    renderer(token) {
      if (token.isImage) {
        const sizeHint = token.width ? { width: token.width, height: token.height } : null;
        return ctx.imageResolver(token.name, sizeHint);
      }
      // Transclusion of another note → fall back to a regular wikilink.
      return ctx.wikilinkResolver(token.name, null, true);
    },
  };
}

function buildWikilinkExtension(ctx) {
  return {
    name: "obsidianWikilink",
    level: "inline",
    start(src) {
      const i = src.indexOf("[[");
      return i < 0 ? undefined : i;
    },
    tokenizer(src) {
      const match = /^\[\[([^\]\n]+?)\]\]/.exec(src);
      if (!match) return undefined;

      const inner = match[1];
      const pipe = inner.indexOf("|");
      const target = pipe >= 0 ? inner.slice(0, pipe).trim() : inner.trim();
      const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : null;

      return {
        type: "obsidianWikilink",
        raw: match[0],
        target,
        alias,
      };
    },
    renderer(token) {
      return ctx.wikilinkResolver(token.target, token.alias, false);
    },
  };
}

function buildDataviewExtension(ctx) {
  return {
    name: "obsidianDataview",
    level: "block",
    start(src) {
      const m = /(^|\n)```dataview\b/.exec(src);
      return m ? (m.index + (m[1] ? 1 : 0)) : undefined;
    },
    tokenizer(src) {
      const match = /^```dataview[^\n]*\n([\s\S]*?)\n```[^\n]*(?:\n|$)/.exec(src);
      if (!match) return undefined;
      return {
        type: "obsidianDataview",
        raw: match[0],
        query: match[1],
      };
    },
    renderer(token) {
      if (typeof ctx.dataviewExecutor !== "function") {
        // Fallback when no executor provided — preserve the query so it's not lost.
        return `<pre><code class="language-dataview">${escapeHtml(token.query)}</code></pre>`;
      }
      try {
        return ctx.dataviewExecutor(token.query);
      } catch (err) {
        const msg = String(err?.message ?? err);
        ctx.warnings?.push({ kind: "dataviewError", error: msg });
        return `<pre class="oi-dataview-error">Dataview error: ${escapeHtml(msg)}</pre>`;
      }
    },
  };
}

function buildCalloutExtension(ctx) {
  return {
    name: "obsidianCallout",
    level: "block",
    start(src) {
      const m = /(^|\n)> \[!/.exec(src);
      return m?.index;
    },
    tokenizer(src) {
      const match = /^> \[!(\w+)\]([+-]?)[^\S\n]*([^\n]*)\n?((?:>[^\n]*\n?)*)/.exec(src);
      if (!match) return undefined;

      const type = match[1].toLowerCase();
      const fold = match[2];
      const title = (match[3] ?? "").trim();
      const bodyRaw = match[4] ?? "";

      // Strip "> " from each body line so we can recursively lex Markdown inside.
      const bodyMd = bodyRaw
        .split("\n")
        .map(l => l.replace(/^>\s?/, ""))
        .join("\n")
        .replace(/\s+$/g, "");

      const tokens = bodyMd ? this.lexer.blockTokens(bodyMd) : [];

      return {
        type: "obsidianCallout",
        raw: match[0],
        calloutType: type,
        title,
        foldable: fold === "+" || fold === "-",
        open: fold !== "-",
        tokens,
      };
    },
    renderer(token) {
      const bodyHtml = token.tokens.length ? this.parser.parse(token.tokens) : "";
      const secret = isSecretCallout(token.calloutType, token.title);

      if (secret && ctx.options?.gmSecretsAsHidden) {
        const idx = ctx.secretBlocks.length;
        const fullHtml = renderCallout({
          type: token.calloutType,
          title: token.title || "🔒",
          bodyHtml,
          foldable: false,
        });
        ctx.secretBlocks.push({
          id: secretBlockId(token.title, idx),
          title: token.title || "🔒",
          preview: extractPreviewText(bodyHtml),
          html: fullHtml,
        });
        // Leave a small marker on the public page so the GM remembers a secret exists.
        return `<p class="oi-secret-marker"><em>🔒 ${escapeHtml(token.title || "Segredo do GM")}</em></p>`;
      }

      return renderCallout({
        type: token.calloutType,
        title: token.title,
        bodyHtml,
        foldable: token.foldable,
        open: token.open,
      });
    },
  };
}

/**
 * Extract a short plain-text preview from a callout body so the secret page
 * gets a meaningful name. Strips HTML tags, decodes basic entities, and
 * returns the first non-empty line up to ~60 chars.
 */
function extractPreviewText(html) {
  if (typeof html !== "string" || !html.trim()) return "";
  const text = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[\s ]+/g, " ")
    .trim();
  if (!text) return "";
  // Trim at word boundary near 60 chars.
  if (text.length <= 60) return text;
  const cut = text.slice(0, 60);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 30 ? cut.slice(0, lastSpace) : cut) + "…";
}

// =========================================================================
// Frontmatter header
// =========================================================================

function renderFrontmatterHeader(fm) {
  if (!fm || typeof fm !== "object") return "";
  const parts = [];

  const subtitle = fm.subtitulo ?? fm.subtitle ?? null;
  if (subtitle && typeof subtitle === "string") {
    parts.push(`<p class="oi-subtitle"><em>${escapeHtml(subtitle)}</em></p>`);
  }

  const lema = fm.lema ?? null;
  if (lema && typeof lema === "string") {
    parts.push(`<p class="oi-subtitle">«${escapeHtml(lema)}»</p>`);
  }

  if (Array.isArray(fm.aliases)) {
    const list = fm.aliases.filter(a => typeof a === "string" && a.trim()).map(escapeHtml);
    if (list.length) {
      parts.push(`<p class="oi-aliases"><span class="oi-aliases-label">Também conhecido como:</span> ${list.join(", ")}</p>`);
    }
  }

  return parts.join("");
}

// =========================================================================
// Sanitization (final pass)
// =========================================================================

const SANITIZE_PATTERNS = [
  /<script[^>]*>[\s\S]*?<\/script>/gi,
  /<iframe[^>]*>[\s\S]*?<\/iframe>/gi,
  /<object[^>]*>[\s\S]*?<\/object>/gi,
  /<embed[^>]*>/gi,
];

function sanitizeHtml(html) {
  if (typeof html !== "string") return "";
  let out = html;
  for (const re of SANITIZE_PATTERNS) out = out.replace(re, "");
  out = out.replace(/\son\w+\s*=\s*"[^"]*"/gi, "");
  out = out.replace(/\son\w+\s*=\s*'[^']*'/gi, "");
  out = out.replace(/javascript:/gi, "");
  return out;
}
