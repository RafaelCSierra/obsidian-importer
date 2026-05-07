/**
 * Obsidian Vault Importer — module entry point.
 *
 * Registers settings, the singleton wizard launcher, and the Journal sidebar
 * button. All real work lives in obsidian-importer.mjs and obsidian-pipeline.mjs.
 */

import ObsidianImporter from "./obsidian-importer.mjs";
import { MODULE_ID } from "./utils.mjs";

let importerInstance = null;

function openImporter() {
  if (!importerInstance) {
    importerInstance = new ObsidianImporter();
    importerInstance.addEventListener("close", () => {
      importerInstance = null;
    });
  }
  importerInstance.render(true);
}

// =========================================================================
// Settings
// =========================================================================

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "defaultRootFolderName", {
    name: "OBSIDIAN_IMPORTER.Settings.DefaultRoot",
    hint: "OBSIDIAN_IMPORTER.Settings.DefaultRootHint",
    scope: "world",
    config: true,
    type: String,
    default: "Obsidian Vault",
  });

  game.settings.register(MODULE_ID, "gmSecretsAsHidden", {
    name: "OBSIDIAN_IMPORTER.Settings.GmSecrets",
    hint: "OBSIDIAN_IMPORTER.Settings.GmSecretsHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "includeFrontmatterHeader", {
    name: "OBSIDIAN_IMPORTER.Settings.FrontmatterHeader",
    hint: "OBSIDIAN_IMPORTER.Settings.FrontmatterHeaderHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, "wikilinkAmbiguityStrategy", {
    name: "OBSIDIAN_IMPORTER.Settings.WikilinkAmbiguity",
    hint: "OBSIDIAN_IMPORTER.Settings.WikilinkAmbiguityHint",
    scope: "world",
    config: true,
    type: String,
    default: "preferSameFolder",
    choices: {
      preferSameFolder: "OBSIDIAN_IMPORTER.Settings.WikilinkAmbiguityChoices.PreferSameFolder",
      alphabetical:     "OBSIDIAN_IMPORTER.Settings.WikilinkAmbiguityChoices.Alphabetical",
    },
  });
});

// =========================================================================
// Sidebar button (Journal directory header)
// =========================================================================

Hooks.on("renderJournalDirectory", (app, html) => {
  if (!game.user?.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;
  const headerActions = root.querySelector(".header-actions");
  if (!headerActions) return;

  // Avoid double-injection on re-renders.
  if (headerActions.querySelector(".oi-sidebar-btn")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.classList.add("oi-sidebar-btn");
  btn.innerHTML = `<i class="fas fa-vault"></i> ${game.i18n.localize("OBSIDIAN_IMPORTER.Button")}`;
  btn.dataset.tooltip = game.i18n.localize("OBSIDIAN_IMPORTER.ButtonHint");
  btn.addEventListener("click", (ev) => {
    ev.preventDefault();
    openImporter();
  });
  headerActions.appendChild(btn);
});

// =========================================================================
// Ready
// =========================================================================

Hooks.once("ready", () => {
  const titleKey = "OBSIDIAN_IMPORTER.Title";
  const localized = game.i18n.localize(titleKey);
  const i18nOk = localized !== titleKey;
  console.log(`${MODULE_ID} | Module loaded and ready. Locale: ${game.i18n.lang}. i18n: ${i18nOk ? "OK" : "FAIL — keys not resolving (check console for fetch errors on lang/*.json)"}`);
});

// Expose the launcher for console / macro usage.
globalThis.ObsidianImporter = { open: openImporter };
