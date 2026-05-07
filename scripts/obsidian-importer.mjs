/**
 * Obsidian Vault Importer — wizard window.
 *
 * Three-step ApplicationV2:
 *   0  Vault   — pick folder, scan files, summarize
 *   1  Preview — choose folders + options
 *   2  Result  — progress bar + summary + warnings
 */

import { MODULE_ID, escapeHtml, escapeAttr, displayPath, stripFolderPrefix, L } from "./utils.mjs";
import { scanFiles, sortedFolders } from "./vault-scanner.mjs";
import { runImport } from "./obsidian-pipeline.mjs";

const { ApplicationV2 } = foundry.applications.api;

export default class ObsidianImporter extends ApplicationV2 {

  /** @type {File[]} */ _files = [];
  /** @type {ReturnType<typeof scanFiles>|null} */ _scan = null;
  /** @type {0|1|2} */ _step = 0;

  _options = {
    rootFolderName: "",
    overwrite: true,
    importImages: true,
    gmSecretsAsHidden: true,
    includeFrontmatterHeader: true,
    selectedFolders: new Set(),
  };

  /** @type {{phase:string, current:number, total:number, message?:string}} */
  _progress = { phase: "idle", current: 0, total: 0 };

  /** @type {Awaited<ReturnType<typeof runImport>>|null} */
  _results = null;

  /** @type {boolean} */ _running = false;

  static DEFAULT_OPTIONS = {
    id: "obsidian-importer",
    classes: ["obsidian-importer"],
    tag: "div",
    window: {
      title: "OBSIDIAN_IMPORTER.Title",
      icon: "fas fa-vault",
      resizable: true,
    },
    position: {
      width: 560,
      height: "auto",
    },
    actions: {
      "pick-folder":  ObsidianImporter.#onPickFolder,
      "step-next":    ObsidianImporter.#onStepNext,
      "step-back":    ObsidianImporter.#onStepBack,
      "start-import": ObsidianImporter.#onStartImport,
      "new-import":   ObsidianImporter.#onNewImport,
      "open-journal": ObsidianImporter.#onOpenJournal,
      "close":        ObsidianImporter.#onClose,
    },
  };

  // -----------------------------------------------------------------------
  // Rendering
  // -----------------------------------------------------------------------

  async _renderHTML() {
    const wrapper = document.createElement("div");
    wrapper.classList.add("oi-wrapper");

    if (this._step === 0)      wrapper.innerHTML = this._renderStepVault();
    else if (this._step === 1) wrapper.innerHTML = this._renderStepPreview();
    else                       wrapper.innerHTML = this._renderStepResult();

    return { wrapper };
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result.wrapper);
  }

  // -----------------------------------------------------------------------
  // Step 0 — Vault
  // -----------------------------------------------------------------------

  _renderStepVault() {
    const hasScan = !!this._scan;
    const totalsLabel = hasScan
      ? L("OBSIDIAN_IMPORTER.Vault.TotalFiles", {
          md: this._scan.mds.length,
          img: this._scan.images.length,
        })
      : L("OBSIDIAN_IMPORTER.Vault.NoFolderSelected");

    const folderRows = hasScan
      ? sortedFolders(this._scan).map(info => `
          <tr>
            <td>${escapeHtml(displayPath(info.path) || "(root)")}</td>
            <td class="oi-col-num">${info.mdCount}</td>
            <td class="oi-col-num">${info.imgCount}</td>
          </tr>`).join("")
      : "";

    return `
      <h2 class="oi-step-title">${escapeHtml(L("OBSIDIAN_IMPORTER.Step.Vault"))}</h2>
      <div class="oi-form">
        <p class="oi-instructions">${escapeHtml(L("OBSIDIAN_IMPORTER.ButtonHint"))}</p>
        <p class="oi-tip">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.TipCloseObsidian"))}</p>
        <div>
          <button type="button" class="oi-btn-primary" data-action="pick-folder">
            <i class="fas fa-folder-open"></i>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.SelectFolder"))}
          </button>
        </div>
        ${hasScan ? `
          <div class="oi-vault-summary">
            <div class="oi-vault-name">
              <i class="fas fa-vault"></i>
              ${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.Detected"))}: <strong>${escapeHtml(this._scan.rootName || "?")}</strong>
            </div>
            <div class="oi-vault-totals">${escapeHtml(totalsLabel)}</div>
          </div>
          <div>
            <div class="oi-section-label">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.FoldersTitle"))}</div>
            <table class="oi-folder-table">
              <thead>
                <tr>
                  <th>${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColFolder"))}</th>
                  <th class="oi-col-num">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColNotes"))}</th>
                  <th class="oi-col-num">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColImages"))}</th>
                </tr>
              </thead>
              <tbody>${folderRows}</tbody>
            </table>
          </div>
        ` : ""}
      </div>
      <div class="oi-footer">
        <button type="button" class="oi-btn-secondary" data-action="close">
          ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.Close"))}
        </button>
        <button type="button" class="oi-btn-primary" data-action="step-next" ${hasScan ? "" : "disabled"}>
          ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.Next"))} →
        </button>
      </div>`;
  }

  // -----------------------------------------------------------------------
  // Step 1 — Preview
  // -----------------------------------------------------------------------

  _renderStepPreview() {
    const folders = sortedFolders(this._scan);
    const folderRows = folders.map(info => {
      const checked = this._options.selectedFolders.has(info.path) ? "checked" : "";
      const label = displayPath(info.path) || "(root)";
      return `
        <tr>
          <td class="oi-col-check">
            <input type="checkbox" name="folder" value="${escapeAttr(info.path)}" ${checked}>
          </td>
          <td>${escapeHtml(label)}</td>
          <td class="oi-col-num">${info.mdCount}</td>
          <td class="oi-col-num">${info.imgCount}</td>
        </tr>`;
    }).join("");

    return `
      <h2 class="oi-step-title">${escapeHtml(L("OBSIDIAN_IMPORTER.Step.Preview"))}</h2>
      <div class="oi-form">
        <div class="form-group">
          <label>${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.RootFolder"))}</label>
          <input type="text" name="root-folder"
            value="${escapeAttr(this._options.rootFolderName)}"
            placeholder="${escapeAttr(L("OBSIDIAN_IMPORTER.Preview.RootFolderPlaceholder"))}">
        </div>

        <div class="oi-section-label">${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.FoldersToImport"))}</div>
        <table class="oi-folder-table">
          <thead>
            <tr>
              <th class="oi-col-check">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColInclude"))}</th>
              <th>${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColFolder"))}</th>
              <th class="oi-col-num">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColNotes"))}</th>
              <th class="oi-col-num">${escapeHtml(L("OBSIDIAN_IMPORTER.Vault.ColImages"))}</th>
            </tr>
          </thead>
          <tbody>${folderRows}</tbody>
        </table>

        <div class="form-group">
          <label>
            <input type="checkbox" name="opt-overwrite" ${this._options.overwrite ? "checked" : ""}>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.Overwrite"))}
          </label>
        </div>
        <div class="form-group">
          <label>
            <input type="checkbox" name="opt-images" ${this._options.importImages ? "checked" : ""}>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.ImportImages"))}
          </label>
        </div>
        <div class="form-group">
          <label>
            <input type="checkbox" name="opt-secrets" ${this._options.gmSecretsAsHidden ? "checked" : ""}>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.GmSecrets"))}
          </label>
        </div>
        <div class="form-group">
          <label>
            <input type="checkbox" name="opt-fmheader" ${this._options.includeFrontmatterHeader ? "checked" : ""}>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Preview.FrontmatterHeader"))}
          </label>
        </div>
      </div>
      <div class="oi-footer">
        <button type="button" class="oi-btn-secondary" data-action="step-back">
          ← ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.Back"))}
        </button>
        <button type="button" class="oi-btn-primary" data-action="start-import">
          <i class="fas fa-file-import"></i>
          ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.StartImport"))}
        </button>
      </div>`;
  }

  // -----------------------------------------------------------------------
  // Step 2 — Result
  // -----------------------------------------------------------------------

  _renderStepResult() {
    const phaseLabel = this._phaseLabel(this._progress.phase);
    const pct = this._progress.total > 0
      ? Math.round((this._progress.current / this._progress.total) * 100)
      : 0;

    const isDone = !this._running && this._results;

    let summaryHtml = "";
    let warningsHtml = "";
    let footerHtml = "";

    if (isDone) {
      const r = this._results;
      summaryHtml = `
        <div class="oi-done-msg">
          ${escapeHtml(L("OBSIDIAN_IMPORTER.Result.Done", { created: r.created, updated: r.updated }))}
        </div>
        <div class="oi-result-summary">
          <span class="oi-result-badge oi-ok">${escapeHtml(L("OBSIDIAN_IMPORTER.Result.Created"))}: <strong>${r.created}</strong></span>
          <span class="oi-result-badge oi-updated">${escapeHtml(L("OBSIDIAN_IMPORTER.Result.Updated"))}: <strong>${r.updated}</strong></span>
          <span class="oi-result-badge oi-skipped">${escapeHtml(L("OBSIDIAN_IMPORTER.Result.Skipped"))}: <strong>${r.skipped}</strong></span>
          <span class="oi-result-badge oi-failed">${escapeHtml(L("OBSIDIAN_IMPORTER.Result.Failed"))}: <strong>${r.failed}</strong></span>
        </div>`;

      if (r.warnings.length) {
        const items = r.warnings.slice(0, 200).map(w => `<li>${escapeHtml(this._formatWarning(w))}</li>`).join("");
        const extra = r.warnings.length > 200 ? `<li><em>… +${r.warnings.length - 200}</em></li>` : "";
        warningsHtml = `
          <details class="oi-warnings">
            <summary>${escapeHtml(L("OBSIDIAN_IMPORTER.Result.SeeWarnings", { count: r.warnings.length }))}</summary>
            <ul>${items}${extra}</ul>
          </details>`;
      }

      footerHtml = `
        <div class="oi-footer">
          <button type="button" class="oi-btn-secondary" data-action="new-import">
            <i class="fas fa-rotate"></i>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.NewImport"))}
          </button>
          <button type="button" class="oi-btn-primary" data-action="open-journal">
            <i class="fas fa-book"></i>
            ${escapeHtml(L("OBSIDIAN_IMPORTER.Action.OpenJournal"))}
          </button>
        </div>`;
    }

    return `
      <h2 class="oi-step-title">${escapeHtml(isDone
        ? L("OBSIDIAN_IMPORTER.Step.Result")
        : phaseLabel)}</h2>
      <div class="oi-progress-wrap">
        <div class="oi-progress-bar" style="width: ${pct}%"></div>
      </div>
      <div class="oi-progress-label">
        ${this._progress.current} / ${this._progress.total}
        ${this._progress.message ? `— <em>${escapeHtml(this._progress.message)}</em>` : ""}
      </div>
      ${summaryHtml}
      ${warningsHtml}
      ${footerHtml}`;
  }

  _phaseLabel(phase) {
    switch (phase) {
      case "reading":   return L("OBSIDIAN_IMPORTER.Phase.Reading");
      case "images":    return L("OBSIDIAN_IMPORTER.Phase.Images");
      case "folders":   return L("OBSIDIAN_IMPORTER.Phase.Folders");
      case "journals":  return L("OBSIDIAN_IMPORTER.Phase.Journals");
      case "wikilinks": return L("OBSIDIAN_IMPORTER.Phase.Wikilinks");
      case "done":      return L("OBSIDIAN_IMPORTER.Phase.Done");
      default:          return L("OBSIDIAN_IMPORTER.Step.Result");
    }
  }

  _formatWarning(w) {
    switch (w.kind) {
      case "brokenWikilink":
        return L("OBSIDIAN_IMPORTER.Warning.BrokenWikilink", { target: w.target, source: w.source ?? "?" });
      case "ambiguousWikilink":
        return L("OBSIDIAN_IMPORTER.Warning.AmbiguousWikilink", { target: w.target, source: w.source ?? "?", chosen: w.chosen ?? "?" });
      case "brokenImage":
        return L("OBSIDIAN_IMPORTER.Warning.BrokenImage", { name: w.name, source: w.source ?? "?" });
      case "invalidFrontmatter":
        return L("OBSIDIAN_IMPORTER.Warning.InvalidFrontmatter", { source: w.source ?? "?" });
      case "uploadFailed":
        return L("OBSIDIAN_IMPORTER.Warning.UploadFailed", { name: w.name, error: w.error ?? "?" });
      case "skippedExisting":
        return L("OBSIDIAN_IMPORTER.Warning.SkippedExisting", { source: w.source ?? "?" });
      case "blockRefUnsupported":
        return L("OBSIDIAN_IMPORTER.Warning.BlockRefUnsupported", { target: w.target ?? "?" });
      default:
        return JSON.stringify(w);
    }
  }

  // -----------------------------------------------------------------------
  // Hidden file input (created once, reused across steps / new imports)
  // -----------------------------------------------------------------------

  _getFolderInput() {
    if (!this._folderInput) {
      this._folderInput = document.createElement("input");
      this._folderInput.type = "file";
      this._folderInput.webkitdirectory = true;
      this._folderInput.style.display = "none";
      this._folderInput.addEventListener("change", () => {
        const files = Array.from(this._folderInput.files ?? []);
        if (files.length === 0) return;
        this._files = files;
        this._scan = scanFiles(files);

        // Pre-select all folders flagged as defaultSelected by the scanner.
        this._options.selectedFolders = new Set(
          [...this._scan.folders.values()]
            .filter(f => f.defaultSelected)
            .map(f => f.path),
        );

        if (!this._options.rootFolderName) {
          this._options.rootFolderName = this._defaultRootName(this._scan.rootName);
        }

        this.render();
      });
      document.body.appendChild(this._folderInput);
    }
    return this._folderInput;
  }

  _defaultRootName(scanRootName) {
    const setting = game.settings.get(MODULE_ID, "defaultRootFolderName");
    return setting?.trim() || scanRootName || "Obsidian Vault";
  }

  async close(options) {
    this._folderInput?.remove();
    this._folderInput = null;
    return super.close(options);
  }

  // -----------------------------------------------------------------------
  // Actions
  // -----------------------------------------------------------------------

  static #onPickFolder() {
    this._getFolderInput().click();
  }

  static #onStepNext() {
    if (!this._scan) {
      ui.notifications.warn(L("OBSIDIAN_IMPORTER.Notify.NoFolderSelected"));
      return;
    }
    this._captureStepValues();
    this._step = 1;
    this.render();
  }

  static #onStepBack() {
    this._captureStepValues();
    this._step = 0;
    this.render();
  }

  static async #onStartImport() {
    this._captureStepValues();

    if (this._options.selectedFolders.size === 0) {
      ui.notifications.warn(L("OBSIDIAN_IMPORTER.Notify.NoFoldersChosen"));
      return;
    }

    this._step = 2;
    this._results = null;
    this._progress = { phase: "reading", current: 0, total: this._scan.mds.length };
    this._running = true;
    this.render();

    // Yield so the progress UI paints before the heavy work starts.
    setTimeout(() => this._runImport(), 50);
  }

  static #onNewImport() {
    this._step = 0;
    this._files = [];
    this._scan = null;
    this._results = null;
    this._progress = { phase: "idle", current: 0, total: 0 };
    this._running = false;
    this._options.selectedFolders = new Set();
    this.render();
  }

  static #onOpenJournal() {
    ui.sidebar?.activateTab?.("journal");
    ui.journal?.render?.(true);
  }

  static #onClose() {
    this.close();
  }

  // -----------------------------------------------------------------------
  // Form value capture
  // -----------------------------------------------------------------------

  _captureStepValues() {
    const el = this.element;
    if (!el) return;

    if (this._step === 1) {
      const root = el.querySelector("[name='root-folder']")?.value?.trim();
      if (root) this._options.rootFolderName = root;

      this._options.overwrite               = el.querySelector("[name='opt-overwrite']")?.checked ?? this._options.overwrite;
      this._options.importImages            = el.querySelector("[name='opt-images']")?.checked ?? this._options.importImages;
      this._options.gmSecretsAsHidden       = el.querySelector("[name='opt-secrets']")?.checked ?? this._options.gmSecretsAsHidden;
      this._options.includeFrontmatterHeader = el.querySelector("[name='opt-fmheader']")?.checked ?? this._options.includeFrontmatterHeader;

      const selected = new Set();
      el.querySelectorAll("[name='folder']:checked").forEach(cb => selected.add(cb.value));
      this._options.selectedFolders = selected;
    }
  }

  // -----------------------------------------------------------------------
  // Import driver
  // -----------------------------------------------------------------------

  async _runImport() {
    try {
      const ambiguityStrategy = game.settings.get(MODULE_ID, "wikilinkAmbiguityStrategy") ?? "preferSameFolder";

      const onProgress = (p) => {
        this._progress = { ...p };
        this.render();
      };

      this._results = await runImport(this._scan, {
        ...this._options,
        ambiguityStrategy,
      }, onProgress);

      this._running = false;
      this.render();

      const created = this._results.created + this._results.updated;
      ui.notifications.info(L("OBSIDIAN_IMPORTER.Notify.Done", { count: created }));
    } catch (err) {
      console.error(`[${MODULE_ID}]`, err);
      this._running = false;
      this._results = {
        created: 0, updated: 0, skipped: 0, failed: 1,
        items: [],
        warnings: [{ kind: "uploadFailed", name: "(import)", error: err?.message ?? String(err) }],
      };
      this.render();
      ui.notifications.error(L("OBSIDIAN_IMPORTER.Notify.Error", { message: err?.message ?? String(err) }));
    }
  }
}
