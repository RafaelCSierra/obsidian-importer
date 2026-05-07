# Obsidian Vault Importer — internal notes

Foundry VTT v13 module that imports an Obsidian vault as Journal Entries.

## Stack

- **Runtime:** Foundry VTT v13 (ES Modules, no bundler)
- **System:** D&D 5e (relationship only — module only uses Journal/Folder APIs)
- **UI Framework:** ApplicationV2 (`foundry.applications.api`)
- **Markdown parser:** `marked` v12 (vendored at `scripts/lib/marked.esm.js`)
- **Localization:** EN + PT-BR

## File map

```
obsidian-importer/
├── module.json
├── README.md
├── CLAUDE.md
├── scripts/
│   ├── main.mjs                  # entry: settings, sidebar hook, singleton
│   ├── obsidian-importer.mjs     # ApplicationV2 wizard (3 steps)
│   ├── obsidian-pipeline.mjs     # phases A–E orchestrator
│   ├── vault-scanner.mjs         # FileList → { mds, images, folders }
│   ├── frontmatter-parser.mjs    # tiny YAML parser (no deps)
│   ├── markdown-converter.mjs    # marked + 3 custom extensions
│   ├── wikilink-resolver.mjs     # placeholder + final substitution
│   ├── image-uploader.mjs        # FilePicker.upload + name→URL map
│   ├── folder-builder.mjs        # findOrCreateFolder + hierarchy cache
│   ├── journal-writer.mjs        # create/update by sourcePath flag
│   ├── callout-renderer.mjs      # > [!type]± rendering + secret detection
│   ├── utils.mjs                 # escape, normalize, paths, MODULE_ID
│   └── lib/
│       └── marked.esm.js         # vendored, do not edit
├── styles/
│   └── obsidian-importer.css     # wizard + .oi-* content classes
└── lang/
    ├── en.json
    └── pt-br.json
```

## Architecture

### Pipeline phases (obsidian-pipeline.mjs)

The full import is a sequence of awaited phases so the wizard's progress bar
stays in sync with what's happening:

1. **A — Read MDs** — `readFileAsText` per file, parse frontmatter, build the
   `parsedMds` array. Build `nameIndex` (Map<normalized name, candidates[]>)
   for wikilink resolution.
2. **B — Upload images** — `FilePicker.upload` each PNG/JPG to
   `worlds/<id>/obsidian-importer/imagens/`. Returns `imageMap` and
   `imageMapNorm` for case/accent-insensitive lookup.
3. **C — Folder hierarchy** — `buildFolderCache` mirrors vault dirs as Foundry
   `Folder`s of type `JournalEntry` under the chosen root.
4. **D — Convert + write journals** — for each MD: `convertMarkdown(body, ctx)`
   returns HTML + `secretBlocks`. Pages are built (one main + one per secret),
   then `findJournalBySourcePath` decides create/update/skip.
5. **E — Resolve wikilink placeholders** — Phase D used a placeholder resolver
   that emitted `<a class="oi-wikilink" data-target="X">Y</a>`. After all
   journals exist (so `plannedJournalIds` is complete), Phase E walks every
   page and replaces placeholders with `@UUID[JournalEntry.id]{label}` using
   the chosen ambiguity strategy.

### Markdown converter (markdown-converter.mjs)

Builds a fresh `Marked` instance per call (closures over `ctx` mean we can't
share state between conversions). Three custom extensions register on it:

- `obsidianEmbed` (inline) — `![[file|w]]`. Distinguishes images vs
  transclusions by extension. Images call `ctx.imageResolver`; transclusions
  fall back to wikilinks.
- `obsidianWikilink` (inline) — `[[Page]]` / `[[Page|Alias]]`. Calls
  `ctx.wikilinkResolver` which during Phase D returns a placeholder.
- `obsidianCallout` (block) — `> [!type]±  Title\n> body`. Recursively lexes
  the body with `this.lexer.blockTokens` so Markdown inside callouts works.
  When a callout is "secret" (warning/danger or 🔒/segredo in title) **and**
  `ctx.options.gmSecretsAsHidden` is true, the renderer pushes the block to
  `ctx.secretBlocks` and emits a small public marker instead of inline HTML.

A frontmatter header (subtitle, lema, aliases) is prepended optionally.
Final HTML goes through `sanitizeHtml` (strips `<script>`, `<iframe>`, event
attrs, `javascript:` URLs).

### Wikilink resolution (wikilink-resolver.mjs)

`buildNameIndex(parsedMds)` produces `Map<normalizedKey, Candidate[]>` where
each candidate has `{ sourcePath, displayName, folderPath, viaAlias }`.

The placeholder format is:
```html
<a class="oi-wikilink" data-target="…" data-alias="…">…</a>
```

Phase E's `replacePlaceholdersInHtml` regex-substitutes these for either the
`@UUID[…]{…}` enricher syntax (when resolved) or a `oi-broken-link` span (when
not).

Ambiguity strategies (`game.settings.get("obsidian-importer", "wikilinkAmbiguityStrategy")`):
- `preferSameFolder` — same folder wins; otherwise alphabetical
- `alphabetical` — first sourcePath wins by sort

### Re-import idempotency

Every imported journal carries `flags.obsidian-importer.sourcePath` (e.g.
`"04 - NPCs/Vorondir Thorngage.md"`). On re-import with **overwrite=true**,
`findJournalBySourcePath` matches and `updateJournal` replaces all pages on
the existing JournalEntry — preserving the id so wikilinks pointing to it
from other journals stay valid.

## Settings

| Key                          | Type    | Default            |
|------------------------------|---------|--------------------|
| `defaultRootFolderName`      | String  | `"Obsidian Vault"` |
| `gmSecretsAsHidden`          | Boolean | `true`             |
| `includeFrontmatterHeader`   | Boolean | `true`             |
| `wikilinkAmbiguityStrategy`  | String  | `"preferSameFolder"` (choices: `preferSameFolder`, `alphabetical`) |

## Hooks

- `init` — register settings
- `renderJournalDirectory` — inject sidebar button (GM only)
- `ready` — log readiness

## Localization namespace

`OBSIDIAN_IMPORTER.*` (Step.*, Vault.*, Preview.*, Action.*, Phase.*, Result.*, Settings.*, Warning.*, Notify.*, Pages.*).

## Design decisions

- **Two-pass wikilinks**: needed because note A may link to note B that's
  created later in the same import. Phase D emits placeholders, Phase E
  substitutes them once all `plannedJournalIds` exist.
- **Per-call Marked instances**: extension renderers close over `ctx`, so we
  must not share a global parser between concurrent imports / different
  source files.
- **Inline HTML for the wizard** (no HBS): each step rendered by a method on
  the class, returning a string. Same pattern as
  `lore-forge/scripts/world-forge-importer.mjs` — keeps the file count low
  and avoids `loadTemplates()` boilerplate.
- **Vendored `marked`**: zero-runtime-deps stance of the workspace. The file
  is a single ESM, ~90KB, MIT-licensed. Update by re-downloading from
  `https://cdn.jsdelivr.net/npm/marked@<ver>/lib/marked.esm.js`.
- **Image dedupe by name+size**: sufficient for a single user's vault; full
  hash-based dedupe would need an extra read pass not worth it for v1.
- **GM secrets default ON**: the user explicitly asked for safer defaults
  during planning; the toggle is exposed in Step 2 of the wizard for
  per-run override.

## Verification (manual)

1. Place `obsidian-importer/` in `Data/modules/`, restart Foundry
2. Enable in **Manage Modules**, console should log `obsidian-importer | Module loaded and ready.`
3. Open Journal sidebar — "Importar Obsidian" button visible (GM only)
4. Click → pick the vault folder → confirm count (44 mds, 9 images for the reference vault)
5. Step 2 → defaults OK → Start Import
6. Step 3 → progress bar reaches 100%, sumário shows `Criados: ~43, Atualizados: 0, Falhas: 0`
7. Open `Obsidian Vault > 04 - NPCs > Vorondir Thorngage`:
   - Image renders at width=200
   - `[[Brener]]` wikilink → clicking opens the Brener journal
   - Secret callout becomes a "🔒 Segredo do GM — …" page (GM-only ownership)
   - Frontmatter visible via `game.journal.find(j => j.name === "Vorondir Thorngage").getFlag("obsidian-importer", "frontmatter")`
8. Re-import with overwrite ON → `Atualizados: 43, Criados: 0`; ids preserved
