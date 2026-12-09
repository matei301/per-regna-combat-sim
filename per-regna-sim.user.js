// ==UserScript==
// @name         Per Regna — Minimum Fleet Combat Helper
// @namespace    https://matei301.github.io/per-regna-combat-sim/
// @version      1.7.0
// @description  Read-only overlay that scans your fleet/research and scout reports to calculate the minimum ships needed (from what you own) for 100% Win or Zero Losses. Supports EN/FR. No automation or game requests.
// @author       Per Regna Tools
// @match        https://*.perregna.com/*
// @match        https://perregna.com/*
// @exclude      https://wiki.perregna.com/*
// @require      https://matei301.github.io/per-regna-combat-sim/game-data.js?v=1.7.0
// @require      https://matei301.github.io/per-regna-combat-sim/i18n.js?v=1.7.0
// @require      https://matei301.github.io/per-regna-combat-sim/combat-engine.js?v=1.7.0
// @require      https://matei301.github.io/per-regna-combat-sim/optimizer.js?v=1.7.0
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const DATA = window.PER_REGNA_DATA;
  const I18N = window.PerRegnaI18n;
  const ENGINE = window.PerRegnaCombat;
  const OPT = window.PerRegnaOptimizer;

  if (!DATA || !ENGINE || !OPT) {
    console.warn("[Per Regna Sim] Required engine scripts failed to load.");
    return;
  }

  const KEY_OWNED = "pr_tm_owned_ships_v1";
  const KEY_SELECTED = "pr_tm_selected_ships_v1";
  const KEY_TECH = "pr_tm_my_tech_v1";
  const KEY_GOAL = "pr_tm_goal_v1";
  const KEY_POS = "pr_tm_pos_v1";
  const KEY_LANG = "pr_tm_lang_v1";

  const shipMap = Object.create(null);
  for (const s of DATA.ships) shipMap[s.name] = s;

  const state = {
    lang: loadJSON(KEY_LANG, "en"),
    ownedShips: loadJSON(KEY_OWNED, {}),
    selectedShips: new Set(loadJSON(KEY_SELECTED, [])),
    myTech: loadJSON(KEY_TECH, {}),
    goal: loadJSON(KEY_GOAL, "flawless"), // 'flawless' | 'win100'
    open: false,
    lastResult: null,
    lastParsed: null,
  };

  function T(key, vars) {
    return I18N ? I18N.t(state.lang, key, vars) : key;
  }

  function saveSelected() {
    saveJSON(KEY_SELECTED, Array.from(state.selectedShips));
  }

  function defaultSelectCombatFromOwned() {
    state.selectedShips.clear();
    for (const name of Object.keys(state.ownedShips)) {
      const s = shipMap[name];
      if (state.ownedShips[name] > 0 && s && s.attack > 0 && s.category === "Combat") {
        state.selectedShips.add(name);
      }
    }
    // If no Combat-category ships found, select any armed owned ship
    if (state.selectedShips.size === 0) {
      for (const name of Object.keys(state.ownedShips)) {
        const s = shipMap[name];
        if (state.ownedShips[name] > 0 && s && s.attack > 0) {
          state.selectedShips.add(name);
        }
      }
    }
    saveSelected();
  }

  function loadJSON(key, fallback) {
    try {
      const raw = typeof GM_getValue === "function" ? GM_getValue(key, null) : localStorage.getItem(key);
      if (!raw) return fallback;
      return typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      const s = JSON.stringify(val);
      if (typeof GM_setValue === "function") GM_setValue(key, s);
      else localStorage.setItem(key, s);
    } catch {}
  }

  function fmt(n) {
    if (!Number.isFinite(n)) return "0";
    if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1) + "k";
    return Math.round(n).toLocaleString();
  }

  function fmtExact(n) {
    return Math.round(n || 0).toLocaleString();
  }

  function formatFleet(obj) {
    const entries = Object.entries(obj || {}).filter(([, v]) => v > 0);
    if (entries.length === 0) return "None";
    return entries.map(([k, v]) => `${fmtExact(v)} ${k}`).join(" + ");
  }

  // Smart DOM card-level scanner for the Research Lab page (all realms R1-R4 in one click).
  // Finds each research title element in the DOM, inspects its card container, and extracts
  // its OWN level while ignoring "Requires: OtherTech L4" prerequisite lines!
  function scanResearchLabDOM() {
    const overlay = document.getElementById("pr-sim-root");
    const techList = DATA.combat_research || [];
    const techByLower = Object.create(null);
    for (const r of techList) techByLower[r.name.toLowerCase()] = r.name;

    const found = {};
    const candidates = document.querySelectorAll("h1, h2, h3, h4, h5, h6, strong, b, span, div, p");
    const levelRe = /\b(?:level|lvl|lv|niv|niveau|l)\.?\s*[:#]?\s*(\d{1,3})\b/i;

    for (const el of candidates) {
      if (overlay && (el === overlay || overlay.contains(el))) continue;
      // Only check leaf-ish title nodes so we don't match giant wrapper divs
      if (el.children && el.children.length > 3) continue;
      const rawText = (el.textContent || "").trim();
      if (!rawText || rawText.length > 48) continue;

      // Exact title match (optionally with trailing colon or level badge)
      const lower = rawText.toLowerCase().replace(/\s*[:\-–—].*$/, "").trim();
      const canonical = techByLower[lower];
      if (!canonical) continue;

      // Skip if this node itself is inside a requirements block
      const parentTextLow = (el.parentElement ? el.parentElement.textContent || "" : "").toLowerCase();
      if (/^(requires|requirements|requis|prérequis|prereq)\b/i.test(parentTextLow.trim())) continue;

      // Walk up 1..4 ancestors to find the card container for this single research
      let card = el;
      for (let up = 0; up < 4 && card.parentElement; up++) {
        const p = card.parentElement;
        if (p === document.body || p === document.documentElement) break;
        const pTxt = (p.textContent || "").trim();
        // Stop climbing if the ancestor contains too much text (multiple cards)
        if (pTxt.length > 650) break;
        card = p;
        // If this ancestor already contains a level indicator, we found the card!
        if (levelRe.test(pTxt)) break;
      }

      const cardLines = (card.innerText || card.textContent || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      // Filter out requirement / prerequisite lines so we NEVER read "Capital Ship Doctrine L4" from another card's reqs
      const ownLines = [];
      let inReqBlock = false;
      for (const ln of cardLines) {
        if (/^(requires|requirements|requis|prérequis|needed|unlock)/i.test(ln)) {
          inReqBlock = true;
          continue;
        }
        if (inReqBlock) {
          // Stop skipping once we hit a button/cost/effect line
          if (/^(cost|coût|research|upgrade|effect|steel|quartz|gas|time)/i.test(ln)) {
            inReqBlock = false;
          } else {
            continue;
          }
        }
        if (/\b(requires|prereq|requis)\b/i.test(ln)) continue;
        ownLines.push(ln);
      }

      // Extract the card's own level from its non-requirement lines
      let lvl = null;
      for (const ln of ownLines) {
        const m = ln.match(levelRe);
        if (m) {
          const val = parseInt(m[1], 10);
          if (Number.isFinite(val) && val >= 0 && val <= 200) {
            lvl = val;
            break;
          }
        }
      }

      if (lvl !== null && lvl > 0) {
        found[canonical] = lvl;
      }
    }

    return found;
  }

  // Extract the best text block from the page:
  // 1) User's highlighted selection (if >= 10 chars)
  // 2) Visible modal / dialog (excluding our own overlay)
  // 3) Full page body text (excluding our own overlay)
  function getPageScanText() {
    const sel = (window.getSelection && window.getSelection().toString().trim()) || "";
    if (sel.length >= 10) return { source: "selection", text: sel };

    const overlay = document.getElementById("pr-sim-root");
    const modals = Array.from(
      document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal, [class*="modal" i], [class*="dialog" i]')
    ).filter((el) => {
      if (overlay && (el === overlay || overlay.contains(el))) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 150 && rect.height > 150;
    });

    if (modals.length > 0) {
      // Pick the last (topmost) modal with substantial text
      for (let i = modals.length - 1; i >= 0; i--) {
        const txt = (modals[i].innerText || "").trim();
        if (txt.length >= 20) return { source: "modal", text: txt };
      }
    }

    // Clone or temporarily hide our overlay text by subtracting it
    const bodyText = document.body ? document.body.innerText || "" : "";
    const overlayText = overlay ? overlay.innerText || "" : "";
    const cleaned = overlayText ? bodyText.replace(overlayText, "") : bodyText;
    return { source: "page", text: cleaned };
  }

  function injectStyles() {
    const css = `
      #pr-sim-root {
        position: fixed;
        bottom: 18px;
        right: 18px;
        z-index: 2147483640;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        color: #e6edf7;
        font-size: 13px;
        line-height: 1.4;
      }
      #pr-sim-fab {
        background: linear-gradient(135deg, #257bf4, #1754b5);
        color: #fff;
        border: 1px solid #60a5fa;
        border-radius: 999px;
        padding: 9px 15px;
        font-weight: 700;
        font-size: 13px;
        cursor: pointer;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      #pr-sim-fab:hover { filter: brightness(1.1); }
      #pr-sim-panel {
        width: 370px;
        max-width: calc(100vw - 24px);
        max-height: 82vh;
        overflow-y: auto;
        background: rgba(15, 22, 36, 0.96);
        border: 1px solid #2b3c5e;
        border-radius: 12px;
        box-shadow: 0 12px 34px rgba(0, 0, 0, 0.6);
        backdrop-filter: blur(8px);
        display: none;
        flex-direction: column;
      }
      #pr-sim-panel.open { display: flex; }
      .pr-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 11px 14px;
        background: #141e33;
        border-bottom: 1px solid #253352;
        border-radius: 12px 12px 0 0;
        cursor: move;
      }
      .pr-head strong { font-size: 13.5px; color: #fff; }
      .pr-close {
        background: transparent;
        border: none;
        color: #8ea0be;
        font-size: 18px;
        cursor: pointer;
        line-height: 1;
        padding: 0 4px;
      }
      .pr-close:hover { color: #fff; }
      .pr-body {
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .pr-row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        align-items: center;
      }
      .pr-btn {
        background: #1b2842;
        border: 1px solid #354b75;
        color: #e6edf7;
        border-radius: 6px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        flex: 1;
        text-align: center;
      }
      .pr-btn:hover { border-color: #4ea1ff; }
      .pr-btn-primary {
        background: linear-gradient(135deg, #257bf4, #1b64d4);
        border-color: #4ea1ff;
        color: #fff;
      }
      .pr-btn-sm { flex: 0 0 auto; padding: 4px 8px; font-size: 11px; }
      .pr-select {
        background: #0e1524;
        border: 1px solid #2b3c5e;
        color: #e6edf7;
        border-radius: 6px;
        padding: 5px 8px;
        font-size: 12px;
        flex: 1;
      }
      .pr-box {
        background: #101829;
        border: 1px solid #243350;
        border-radius: 8px;
        padding: 8px 10px;
        font-size: 12px;
      }
      .pr-muted { color: #8ea0be; font-size: 11.5px; }
      .pr-ok { color: #2dd48f; font-weight: 700; }
      .pr-warn { color: #f5b942; font-weight: 700; }
      .pr-err { color: #ff5c6c; font-weight: 600; }
      .pr-pills {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 6px;
      }
      .pr-pill {
        background: #0b111e;
        border: 1px solid #2dd48f;
        border-radius: 6px;
        padding: 4px 8px;
        font-size: 12px;
        font-weight: 700;
        color: #a7f3d0;
        cursor: pointer;
        user-select: none;
        transition: transform 0.1s ease, background 0.15s ease;
      }
      .pr-pill:hover {
        background: rgba(45, 212, 143, 0.2);
        transform: translateY(-1px);
      }
      .pr-pill.copied {
        background: #2dd48f !important;
        color: #0b111e !important;
      }
      .pr-pill.build {
        border-color: #f5b942;
        color: #fde68a;
      }
      .pr-pill.build:hover {
        background: rgba(245, 185, 66, 0.22);
      }
      .pr-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        margin-top: 6px;
      }
      .pr-chip {
        background: #0b111e;
        border: 1px solid #2b3c5e;
        color: #7d8fb0;
        border-radius: 5px;
        padding: 3px 7px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        user-select: none;
      }
      .pr-chip:hover { border-color: #4ea1ff; color: #e6edf7; }
      .pr-chip.active {
        background: rgba(78, 161, 255, 0.2);
        border-color: #4ea1ff;
        color: #fff;
      }
      .pr-tech-editor {
        display: none;
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        margin-top: 8px;
        max-height: 180px;
        overflow-y: auto;
        padding-top: 6px;
        border-top: 1px solid #1f2c47;
      }
      .pr-tech-editor.open { display: grid; }
      .pr-tech-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 4px;
        background: #0b111e;
        border: 1px solid #243350;
        border-radius: 5px;
        padding: 3px 6px;
        font-size: 11px;
      }
      .pr-tech-item input {
        width: 40px;
        background: #141e33;
        border: 1px solid #2b3c5e;
        border-radius: 4px;
        color: #fff;
        padding: 2px 4px;
        text-align: right;
        font-size: 11px;
      }
      .pr-footer {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
        color: #8ea0be;
        padding-top: 4px;
        border-top: 1px solid #1f2c47;
      }
      .pr-footer a { color: #4ea1ff; text-decoration: none; }
      .pr-footer a:hover { text-decoration: underline; }
    `;
    if (typeof GM_addStyle === "function") {
      GM_addStyle(css);
    } else {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
    }
  }

  function buildUI() {
    if (document.getElementById("pr-sim-root")) return;

    const root = document.createElement("div");
    root.id = "pr-sim-root";
    root.innerHTML = `
      <button id="pr-sim-fab" title="Open Per Regna Minimum Fleet Helper">⚔️ Min Fleet</button>
      <div id="pr-sim-panel">
        <div class="pr-head" id="pr-sim-drag">
          <strong id="pr-tm-title">⚔️ Per Regna — Min Fleet Helper</strong>
          <div style="display:flex;align-items:center;gap:6px;">
            <button class="pr-btn pr-btn-sm" id="pr-btn-lang" title="Switch EN / FR">EN/FR</button>
            <button class="pr-close" id="pr-sim-close" title="Minimize">×</button>
          </div>
        </div>
        <div class="pr-body">
          <div class="pr-box">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
              <strong>Your Ships (Click to Use/Skip)</strong>
              <div style="display:flex;gap:4px;">
                <button class="pr-btn pr-btn-sm" id="pr-btn-sel-combat" title="Select combat ships only">Combat</button>
                <button class="pr-btn pr-btn-sm" id="pr-btn-sel-all" title="Select all scanned ships">All</button>
                <button class="pr-btn pr-btn-sm" id="pr-btn-clear-my">Clear</button>
              </div>
            </div>
            <div id="pr-my-summary" class="pr-muted" style="margin-top:4px;"></div>
            <div id="pr-ship-chips" class="pr-chips"></div>
            <div class="pr-row" style="margin-top:8px;">
              <button class="pr-btn" id="pr-btn-scan-fleet" title="Open your Fleet/Hangar screen (or highlight your ships) and click">Scan My Ships</button>
              <button class="pr-btn" id="pr-btn-scan-tech" title="Open your Research Lab and click to scan all realms">Scan My Tech</button>
              <button class="pr-btn pr-btn-sm" id="pr-btn-edit-tech" title="View or edit your saved combat research levels">Techs</button>
            </div>
            <div id="pr-tech-editor" class="pr-tech-editor"></div>
          </div>

          <div class="pr-row">
            <select id="pr-goal-select" class="pr-select">
              <option value="flawless">Zero Losses (100% Survival)</option>
              <option value="win100">100% Win (Losses Allowed)</option>
            </select>
            <button class="pr-btn pr-btn-primary" id="pr-btn-solve">Scan Report &amp; Solve</button>
          </div>

          <div id="pr-status" class="pr-muted">
            Tip: Open a Scout Report (or highlight its text) and click <strong>Scan Report &amp; Solve</strong>.
          </div>

          <div id="pr-result-box"></div>

          <div class="pr-footer">
            <span>Read-only local calc</span>
            <a href="https://matei301.github.io/per-regna-combat-sim/" target="_blank" rel="noopener">Open Full Simulator ↗</a>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(root);

    const fab = document.getElementById("pr-sim-fab");
    const panel = document.getElementById("pr-sim-panel");
    const dragHead = document.getElementById("pr-sim-drag");
    const closeBtn = document.getElementById("pr-sim-close");
    const goalSel = document.getElementById("pr-goal-select");
    goalSel.value = state.goal;

    // Restore saved screen position (if any) and keep clamped inside viewport
    function clampPos(left, top) {
      const w = root.offsetWidth || 120;
      const h = root.offsetHeight || 44;
      const maxL = Math.max(8, window.innerWidth - w - 8);
      const maxT = Math.max(8, window.innerHeight - h - 8);
      return {
        left: Math.max(8, Math.min(maxL, left)),
        top: Math.max(8, Math.min(maxT, top)),
      };
    }

    function applyPos(left, top) {
      const p = clampPos(left, top);
      root.style.left = p.left + "px";
      root.style.top = p.top + "px";
      root.style.right = "auto";
      root.style.bottom = "auto";
      return p;
    }

    const savedPos = loadJSON(KEY_POS, null);
    if (savedPos && Number.isFinite(savedPos.left) && Number.isFinite(savedPos.top)) {
      applyPos(savedPos.left, savedPos.top);
    }

    window.addEventListener("resize", () => {
      if (root.style.left && root.style.top) {
        applyPos(parseFloat(root.style.left), parseFloat(root.style.top));
      }
    });

    // Make both the header bar and the minimized FAB draggable
    let dragMoved = false;
    function attachDrag(handleEl) {
      handleEl.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        if (e.target && e.target.closest && e.target.closest("button")) return;
        const rect = root.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origLeft = rect.left;
        const origTop = rect.top;
        dragMoved = false;

        handleEl.setPointerCapture?.(e.pointerId);

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
            dragMoved = true;
          }
          if (dragMoved) {
            applyPos(origLeft + dx, origTop + dy);
          }
        };

        const onUp = (ev) => {
          handleEl.releasePointerCapture?.(ev.pointerId);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (dragMoved) {
            const r = root.getBoundingClientRect();
            saveJSON(KEY_POS, { left: Math.round(r.left), top: Math.round(r.top) });
          }
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    attachDrag(dragHead);
    attachDrag(fab);

    fab.addEventListener("click", () => {
      if (dragMoved) {
        dragMoved = false;
        return;
      }
      state.open = true;
      fab.style.display = "none";
      panel.classList.add("open");
      if (root.style.left && root.style.top) {
        applyPos(parseFloat(root.style.left), parseFloat(root.style.top));
      }
      renderMySummary();
    });

    closeBtn.addEventListener("click", () => {
      state.open = false;
      panel.classList.remove("open");
      fab.style.display = "flex";
    });

    goalSel.addEventListener("change", () => {
      state.goal = goalSel.value;
      saveJSON(KEY_GOAL, state.goal);
    });

    document.getElementById("pr-btn-sel-combat").addEventListener("click", () => {
      defaultSelectCombatFromOwned();
      renderMySummary();
    });

    document.getElementById("pr-btn-sel-all").addEventListener("click", () => {
      state.selectedShips.clear();
      for (const name of Object.keys(state.ownedShips)) {
        if (state.ownedShips[name] > 0 && shipMap[name] && shipMap[name].attack > 0) {
          state.selectedShips.add(name);
        }
      }
      saveSelected();
      renderMySummary();
    });

    document.getElementById("pr-btn-clear-my").addEventListener("click", () => {
      state.ownedShips = {};
      state.selectedShips.clear();
      state.myTech = {};
      saveJSON(KEY_OWNED, state.ownedShips);
      saveSelected();
      saveJSON(KEY_TECH, state.myTech);
      renderMySummary();
      setStatus("Cleared saved fleet and research.", "pr-muted");
    });

    document.getElementById("pr-btn-scan-fleet").addEventListener("click", () => {
      const scan = getPageScanText();
      const parsed = OPT.parseScoutReportText(scan.text, DATA);
      const countTypes = Object.keys(parsed.ships).length;
      if (countTypes === 0) {
        setStatus("No ships found on screen. Open your Fleet/Hangar view or highlight your ship list first.", "pr-warn");
        return;
      }
      state.ownedShips = parsed.ships;
      saveJSON(KEY_OWNED, state.ownedShips);
      // Keep any previously selected ships that still exist, or default to combat ships
      const validExisting = Array.from(state.selectedShips).filter((k) => state.ownedShips[k] > 0);
      if (validExisting.length === 0) {
        defaultSelectCombatFromOwned();
      } else {
        state.selectedShips = new Set(validExisting);
        saveSelected();
      }
      renderMySummary();
      setStatus(`Saved ${countTypes} ship types from ${scan.source}! Click chips above to toggle which ships to use.`, "pr-ok");
    });

    function renderTechEditor() {
      const ed = document.getElementById("pr-tech-editor");
      if (!ed) return;
      ed.innerHTML = "";
      for (const r of DATA.combat_research || []) {
        const val = state.myTech[r.name] || 0;
        const row = document.createElement("div");
        row.className = "pr-tech-item";
        row.title = `R${r.realm}: ${(r.effects || []).join(" | ")}`;
        row.innerHTML = `
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">R${r.realm} ${r.name}</span>
          <input type="number" min="0" max="200" value="${val > 0 ? val : ""}" placeholder="0" />
        `;
        const inp = row.querySelector("input");
        inp.addEventListener("input", () => {
          const n = Math.max(0, Math.min(200, Math.floor(Number(inp.value) || 0)));
          if (n > 0) state.myTech[r.name] = n;
          else delete state.myTech[r.name];
          saveJSON(KEY_TECH, state.myTech);
          renderMySummary();
        });
        ed.appendChild(row);
      }
    }

    document.getElementById("pr-btn-edit-tech").addEventListener("click", () => {
      const ed = document.getElementById("pr-tech-editor");
      if (!ed) return;
      const opening = !ed.classList.contains("open");
      ed.classList.toggle("open", opening);
      if (opening) renderTechEditor();
    });

    document.getElementById("pr-btn-scan-tech").addEventListener("click", () => {
      const sel = (window.getSelection && window.getSelection().toString().trim()) || "";
      let scanned = {};
      let via = "Research Lab DOM";
      if (sel.length >= 10) {
        scanned = OPT.parseScoutReportText(sel, DATA).tech || {};
        via = "selection";
      } else {
        // Card-level DOM scan across ALL realms in the open Research Lab (ignores "Requires:" lines!)
        scanned = scanResearchLabDOM();
        if (Object.keys(scanned).length === 0) {
          const scan = getPageScanText();
          scanned = OPT.parseScoutReportText(scan.text, DATA).tech || {};
          via = scan.source;
        }
      }

      const countTechs = Object.keys(scanned).length;
      if (countTechs === 0) {
        setStatus("No combat research found on screen. Open Research Lab (or click Techs to enter manually).", "pr-warn");
        return;
      }
      // Replace stale requirement-polluted tech with clean full-page scan when scanning DOM
      state.myTech = via === "selection" ? Object.assign({}, state.myTech, scanned) : scanned;
      saveJSON(KEY_TECH, state.myTech);
      renderMySummary();
      const ed = document.getElementById("pr-tech-editor");
      if (ed && ed.classList.contains("open")) renderTechEditor();
      setStatus(`Saved ${countTechs} combat techs from ${via}! Click "Techs" to verify.`, "pr-ok");
    });

    function applyTmLanguage() {
      const fabEl = document.getElementById("pr-sim-fab");
      if (fabEl) fabEl.textContent = T("tmFab");
      const titleEl = document.getElementById("pr-tm-title");
      if (titleEl) titleEl.textContent = T("tmTitle");
      const langBtn = document.getElementById("pr-btn-lang");
      if (langBtn) langBtn.textContent = state.lang === "fr" ? "FR → EN" : "EN → FR";
      const scanFleetBtn = document.getElementById("pr-btn-scan-fleet");
      if (scanFleetBtn) scanFleetBtn.textContent = T("tmScanShips");
      const scanTechBtn = document.getElementById("pr-btn-scan-tech");
      if (scanTechBtn) scanTechBtn.textContent = T("tmScanTech");
      const solveBtn = document.getElementById("pr-btn-solve");
      if (solveBtn) solveBtn.textContent = T("tmSolveBtn");
      const clearBtn = document.getElementById("pr-btn-clear-my");
      if (clearBtn) clearBtn.textContent = T("btnClear");
      const selAllBtn = document.getElementById("pr-btn-sel-all");
      if (selAllBtn) selAllBtn.textContent = T("all");
      const selCombatBtn = document.getElementById("pr-btn-sel-combat");
      if (selCombatBtn) selCombatBtn.textContent = T("tmCombat");
      if (goalSel && goalSel.options.length >= 2) {
        goalSel.options[0].textContent = T("tmGoalFlawless");
        goalSel.options[1].textContent = T("tmGoalWin");
      }
      renderMySummary();
    }

    document.getElementById("pr-btn-lang").addEventListener("click", () => {
      state.lang = state.lang === "fr" ? "en" : "fr";
      saveJSON(KEY_LANG, state.lang);
      applyTmLanguage();
    });

    document.getElementById("pr-btn-solve").addEventListener("click", runSolveFromPage);

    applyTmLanguage();
  }

  function setStatus(html, cls) {
    const el = document.getElementById("pr-status");
    if (!el) return;
    el.className = cls || "pr-muted";
    el.innerHTML = html;
  }

  function renderMySummary() {
    const el = document.getElementById("pr-my-summary");
    const chipsEl = document.getElementById("pr-ship-chips");
    if (!el || !chipsEl) return;

    const shipTypes = Object.keys(state.ownedShips).filter((k) => state.ownedShips[k] > 0);
    const activeTypes = shipTypes.filter((k) => state.selectedShips.has(k));
    const techLvls = Object.values(state.myTech).reduce((a, b) => a + (Number(b) || 0), 0);

    chipsEl.innerHTML = "";
    if (shipTypes.length === 0) {
      el.innerHTML = `No ships saved yet. Open your Fleet/Hangar and click <strong>Scan My Ships</strong>.`;
      return;
    }

    el.innerHTML = `Using <strong>${activeTypes.length}/${shipTypes.length}</strong> ship types · <strong>${techLvls}</strong> tech lvls`;

    for (const name of shipTypes) {
      const qty = state.ownedShips[name];
      const active = state.selectedShips.has(name);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "pr-chip" + (active ? " active" : "");
      chip.textContent = `${active ? "✓ " : ""}${name} (${fmt(qty)})`;
      chip.title = active ? "Click to leave at home" : "Click to include in battle";
      chip.addEventListener("click", () => {
        if (state.selectedShips.has(name)) state.selectedShips.delete(name);
        else state.selectedShips.add(name);
        saveSelected();
        renderMySummary();
      });
      chipsEl.appendChild(chip);
    }
  }

  function runSolveFromPage() {
    const resBox = document.getElementById("pr-result-box");
    const scan = getPageScanText();
    const parsed = OPT.parseScoutReportText(scan.text, DATA);

    const hasEnemy =
      Object.keys(parsed.ships).length > 0 || Object.keys(parsed.defenses).length > 0;
    if (!hasEnemy) {
      setStatus("No enemy ships or defenses detected on screen. Open a Scout Report or highlight its text.", "pr-err");
      resBox.innerHTML = "";
      return;
    }

    // Build active owned fleet from ONLY the toggled-ON ships
    const activeOwned = {};
    const activeNames = [];
    for (const name of Object.keys(state.ownedShips)) {
      if (state.ownedShips[name] > 0 && state.selectedShips.has(name)) {
        activeOwned[name] = state.ownedShips[name];
        activeNames.push(name);
      }
    }

    const hasAnyScanned = Object.keys(state.ownedShips).some((k) => state.ownedShips[k] > 0);
    if (hasAnyScanned && activeNames.length === 0) {
      setStatus("Select at least one of your ships (click the ship chips above) to use in battle.", "pr-warn");
      resBox.innerHTML = "";
      return;
    }

    const allowedShips =
      activeNames.length > 0
        ? activeNames
        : DATA.ships.filter((s) => s.realm <= 3 && s.attack > 0).map((s) => s.name);

    setStatus(
      `Scanning ${Object.keys(parsed.ships).length} enemy ships, ${Object.keys(parsed.defenses).length} defenses (${scan.source})...`,
      "pr-muted"
    );

    setTimeout(() => {
      const res = OPT.findMinimumFleet(
        { ships: parsed.ships, defenses: parsed.defenses, tech: parsed.tech || {} },
        allowedShips,
        state.myTech,
        {
          goal: state.goal,
          metric: "weighted_cost",
          includeMixed: true,
          ownedShips: activeNames.length > 0 ? activeOwned : null,
          verifyTrials: 25,
          data: DATA,
          engine: ENGINE,
        }
      );

      if (!res.ok) {
        setStatus(res.error, "pr-err");
        resBox.innerHTML = "";
        return;
      }

      state.lastResult = res;
      renderResult(res, parsed);
    }, 15);
  }

  function copyPlainText(text) {
    const str = String(text);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(str).catch(() => fallbackCopy(str));
    }
    fallbackCopy(str);
    return Promise.resolve();
  }

  function fallbackCopy(str) {
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {}
    ta.remove();
  }

  function buildCalibrationSnapshot(res, parsed, primary, worst) {
    return JSON.stringify(
      {
        source: "tampermonkey-v1.7.0",
        goal: res.goal,
        ownedStatus: res.ownedStatus,
        attacker: {
          sentFleet: primary.fleet,
          ownedSelected: res.ownedBase || {},
          tech: state.myTech,
        },
        defender: {
          ships: parsed.ships,
          defenses: parsed.defenses,
          tech: parsed.tech || {},
        },
        ourSimWorstCase: {
          winner: worst.winner,
          rounds: worst.roundsFought,
          lostCount: worst.attackerLostCount,
          lost: worst.attackerLost,
          roundsLog: (worst.roundsLog || []).map((r) => ({
            r: r.round,
            atkShd: r.atkShieldPool,
            defDmg: r.defRawDamage,
            atkAbs: r.atkShieldAbsorbed,
            atkLost: r.atkLosses,
            defShd: r.defShieldPool,
            atkDmg: r.atkRawDamage,
            defShipsRem: r.defShipsRemaining,
            defDefsRem: r.defDefsRemaining,
          })),
        },
      },
      null,
      2
    );
  }

  function renderResult(res, parsed) {
    const resBox = document.getElementById("pr-result-box");
    const primary = res.allSelectedMix || res.best;
    const worst = (res.allSelectedMix && res.allSelectedMixWorstLog) || res.bestWorstLog;
    const goalLabel = res.goal === "flawless" ? "0 Losses" : "100% Win";

    const makePill = (name, qty, extraClass, prefix) => {
      const rawNum = Math.round(qty);
      return `<span class="pr-pill ${extraClass || ""}" data-copy-num="${rawNum}" title="Click to copy ${rawNum}">${prefix || ""}${fmtExact(rawNum)}× ${name}</span>`;
    };

    if (res.ownedStatus === "sufficient") {
      setStatus(`✓ Your selected ships beat this target (${goalLabel})!`, "pr-ok");
      const pills = Object.entries(primary.fleet)
        .map(([k, v]) => makePill(k, v, "", ""))
        .join("");

      resBox.innerHTML = `
        <div class="pr-box">
          <div><strong>Minimum Mix of All Selected Ships</strong> <span class="pr-muted">(click # to copy)</span></div>
          <div class="pr-pills">${pills}</div>
          <div class="pr-muted" style="margin-top:8px;">
            Rounds: <strong>${worst.roundsFought}</strong> ·
            Worst-case losses: <strong>${worst.attackerLostCount === 0 ? "0" : formatFleet(worst.attackerLost)}</strong> ·
            Cargo: <strong>${fmt(primary.costInfo.cargoTotal)}</strong>
          </div>
          <div class="pr-row" style="margin-top:8px;">
            <button class="pr-btn pr-btn-sm" id="pr-copy-res">Copy All</button>
            <button class="pr-btn pr-btn-sm" id="pr-copy-cal" title="Copy full inputs + round breakdown to calibrate against in-game simulator">Copy Calibration Data</button>
          </div>
        </div>
      `;
    } else if (res.ownedStatus === "needs_more") {
      const curWin = res.ownedAloneEval ? (res.ownedAloneEval.winRate * 100).toFixed(0) : "0";
      setStatus(`Your selected ships alone: ${curWin}% win — need reinforcements for ${goalLabel}.`, "pr-warn");
      const addPills = Object.entries(primary.additional)
        .map(([k, v]) => makePill(k, v, "build", "+"))
        .join("");

      resBox.innerHTML = `
        <div class="pr-box">
          <div><strong>Minimum Additional (All Selected)</strong> <span class="pr-muted">(click # to copy)</span></div>
          <div class="pr-pills">${addPills}</div>
          <div class="pr-muted" style="margin-top:8px;">
            Build Cost: <strong>${fmt(primary.additionalCostInfo.weightedTotal)}</strong> ·
            Total Fleet: ${formatFleet(primary.fleet)}
          </div>
          <div class="pr-row" style="margin-top:8px;">
            <button class="pr-btn pr-btn-sm" id="pr-copy-res">Copy Total Fleet</button>
            <button class="pr-btn pr-btn-sm" id="pr-copy-cal" title="Copy full inputs + round breakdown to calibrate against in-game simulator">Copy Calibration Data</button>
          </div>
        </div>
      `;
    } else {
      setStatus(`Minimum mix found (${goalLabel}) — save your ships to trim from what you own.`, "pr-ok");
      const pills = Object.entries(primary.fleet)
        .map(([k, v]) => makePill(k, v, "", ""))
        .join("");
      resBox.innerHTML = `
        <div class="pr-box">
          <div><strong>Minimum Mix of All Selected Ships</strong> <span class="pr-muted">(click # to copy)</span></div>
          <div class="pr-pills">${pills}</div>
          <div class="pr-muted" style="margin-top:8px;">
            Weighted Cost: <strong>${fmt(primary.costInfo.weightedTotal)}</strong> ·
            Rounds: <strong>${worst.roundsFought}</strong>
          </div>
          <div class="pr-row" style="margin-top:8px;">
            <button class="pr-btn pr-btn-sm" id="pr-copy-res">Copy All</button>
            <button class="pr-btn pr-btn-sm" id="pr-copy-cal" title="Copy full inputs + round breakdown to calibrate against in-game simulator">Copy Calibration Data</button>
          </div>
        </div>
      `;
    }

    resBox.querySelectorAll(".pr-pill[data-copy-num]").forEach((pill) => {
      pill.addEventListener("click", () => {
        const num = pill.getAttribute("data-copy-num");
        const orig = pill.textContent;
        copyPlainText(num);
        pill.classList.add("copied");
        pill.textContent = `✓ Copied ${num}`;
        setTimeout(() => {
          pill.classList.remove("copied");
          pill.textContent = orig;
        }, 900);
      });
    });

    const copyBtn = document.getElementById("pr-copy-res");
    if (copyBtn) {
      copyBtn.addEventListener("click", () => {
        copyPlainText(formatFleet(primary.fleet));
        const orig = copyBtn.textContent;
        copyBtn.textContent = "Copied!";
        setTimeout(() => (copyBtn.textContent = orig), 1200);
      });
    }

    const calBtn = document.getElementById("pr-copy-cal");
    if (calBtn) {
      calBtn.addEventListener("click", () => {
        copyPlainText(buildCalibrationSnapshot(res, parsed, primary, worst));
        const orig = calBtn.textContent;
        calBtn.textContent = "✓ Copied Data!";
        setTimeout(() => (calBtn.textContent = orig), 1400);
      });
    }
  }

  injectStyles();
  buildUI();
})();
