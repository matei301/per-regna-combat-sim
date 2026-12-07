// Per Regna Combat Simulator UI Controller
(function () {
  "use strict";

  const DATA = window.PER_REGNA_DATA;
  const I18N = window.PerRegnaI18n;
  const ENGINE = window.PerRegnaCombat;
  const OPT = window.PerRegnaOptimizer;

  const STORAGE_KEY_UNLOCKED = "perregna_sim_unlocked_v1";
  const STORAGE_KEY_ATK_TECH = "perregna_sim_atk_tech_v1";
  const STORAGE_KEY_OWNED = "perregna_sim_owned_v1";
  const STORAGE_KEY_LANG = "perregna_sim_lang_v1";

  const state = {
    lang: I18N ? I18N.getLang(STORAGE_KEY_LANG) : "en",
    enemyShips: {},
    enemyDefenses: {},
    enemyTech: {},
    attackerTech: {},
    ownedShips: {},
    sandboxShips: {},
    unlockedShips: new Set(),
    enemyRealmFilter: "all",
    lastSolution: null,
  };

  function T(key, vars) {
    return I18N ? I18N.t(state.lang, key, vars) : key;
  }

  function applyLanguage() {
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = T(el.getAttribute("data-i18n"));
    });
    document.querySelectorAll("[data-i18n-html]").forEach((el) => {
      el.innerHTML = T(el.getAttribute("data-i18n-html"));
    });
    const pasteBox = document.getElementById("scout-paste-input");
    if (pasteBox) pasteBox.placeholder = T("pastePlaceholder");

    document.querySelectorAll(".lang-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.lang === state.lang);
    });

    // Re-render dynamic grids & labels
    renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", state.enemyRealmFilter);
    renderUnitGrid("enemy-defenses-grid", DATA.defenses, state.enemyDefenses, "defense", "all");
    renderUnitGrid("owned-ships-grid", DATA.ships, state.ownedShips, "ship", "all", () => {
      saveOwnedShips();
      updateOwnedBadge();
    });
    renderUnitGrid("sandbox-ships-grid", DATA.ships, state.sandboxShips, "ship", "all");
    renderUnlockedShips();
    updateOwnedBadge();
    updateEnemySummary();
    if (state.lastSolution) renderOptimizerResults(state.lastSolution);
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

  function prioLabel(p) {
    if (p === 1) return T("prioFront");
    if (p === 2) return T("prioMid");
    return T("prioRear");
  }

  function loadSavedPrefs() {
    try {
      const savedUnlocked = JSON.parse(localStorage.getItem(STORAGE_KEY_UNLOCKED) || "null");
      if (Array.isArray(savedUnlocked) && savedUnlocked.length > 0) {
        state.unlockedShips = new Set(savedUnlocked);
      } else {
        // Default: Realm 1 & 2 Combat ships
        DATA.ships.forEach((s) => {
          if (s.realm <= 2 && s.attack > 0 && s.category === "Combat") {
            state.unlockedShips.add(s.name);
          }
        });
      }
    } catch {
      DATA.ships.forEach((s) => {
        if (s.realm <= 2 && s.attack > 0) state.unlockedShips.add(s.name);
      });
    }

    try {
      const savedTech = JSON.parse(localStorage.getItem(STORAGE_KEY_ATK_TECH) || "null");
      if (savedTech && typeof savedTech === "object") {
        state.attackerTech = savedTech;
      }
    } catch {
      state.attackerTech = {};
    }

    try {
      const savedOwned = JSON.parse(localStorage.getItem(STORAGE_KEY_OWNED) || "null");
      if (savedOwned && typeof savedOwned === "object") {
        state.ownedShips = savedOwned;
      }
    } catch {
      state.ownedShips = {};
    }
  }

  function saveUnlocked() {
    try {
      localStorage.setItem(STORAGE_KEY_UNLOCKED, JSON.stringify(Array.from(state.unlockedShips)));
    } catch {}
  }

  function saveAttackerTech() {
    try {
      localStorage.setItem(STORAGE_KEY_ATK_TECH, JSON.stringify(state.attackerTech));
    } catch {}
  }

  function saveOwnedShips() {
    try {
      localStorage.setItem(STORAGE_KEY_OWNED, JSON.stringify(state.ownedShips));
    } catch {}
  }

  function updateOwnedBadge() {
    let total = 0;
    let types = 0;
    for (const k in state.ownedShips) {
      if (state.ownedShips[k] > 0) {
        total += state.ownedShips[k];
        types++;
      }
    }
    const badge = document.getElementById("owned-ships-count");
    if (badge) {
      badge.textContent = total > 0 ? `${fmt(total)} ${T("shipsWord")} (${types})` : `0 ${T("shipsWord")}`;
    }
  }

  function renderUnitGrid(containerId, items, storeObj, kind, realmFilter, onUpdate) {
    const el = document.getElementById(containerId);
    el.innerHTML = "";
    const filtered = items.filter((u) => realmFilter === "all" || String(u.realm) === String(realmFilter));

    for (const u of filtered) {
      const val = storeObj[u.name] || 0;
      const row = document.createElement("div");
      row.className = "unit-row" + (val > 0 ? " has-value" : "");

      const hpVal = kind === "ship" ? u.defense : u.hp;
      row.title = `${u.name} (Realm ${u.realm}) — Atk: ${fmtExact(u.attack)} | Hull: ${fmtExact(hpVal)} | Shd: ${fmtExact(u.shield)}`;

      const subText =
        kind === "ship"
          ? `R${u.realm} · ${prioLabel(u.priority)} · Atk ${fmt(u.attack)}`
          : `R${u.realm} · ${u.category} · Atk ${fmt(u.attack)}`;

      row.innerHTML = `
        <div class="unit-meta">
          <span class="unit-name">${u.name}</span>
          <span class="unit-sub">
            <span class="realm-dot r${u.realm}"></span>
            ${subText}
          </span>
        </div>
        <input
          type="number"
          min="0"
          step="1"
          class="unit-input"
          value="${val > 0 ? val : ""}"
          placeholder="0"
          data-unit="${u.name}"
        />
      `;

      const input = row.querySelector("input");
      input.addEventListener("input", () => {
        const n = Math.max(0, Math.floor(Number(input.value) || 0));
        if (n > 0) {
          storeObj[u.name] = n;
          row.classList.add("has-value");
        } else {
          delete storeObj[u.name];
          row.classList.remove("has-value");
        }
        if (onUpdate) onUpdate();
        else updateEnemySummary();
      });

      el.appendChild(row);
    }
  }

  function renderTechGrid(containerId, storeObj, onChange) {
    const el = document.getElementById(containerId);
    el.innerHTML = "";
    for (const r of DATA.combat_research) {
      const val = storeObj[r.name] || 0;
      const row = document.createElement("div");
      row.className = "tech-row";
      row.title = (r.effects || []).join(" | ");
      row.innerHTML = `
        <span><span class="realm-dot r${r.realm}"></span> ${r.name}</span>
        <input type="number" min="0" max="200" step="1" value="${val > 0 ? val : ""}" placeholder="0" />
      `;
      const input = row.querySelector("input");
      input.addEventListener("input", () => {
        const n = Math.max(0, Math.floor(Number(input.value) || 0));
        if (n > 0) storeObj[r.name] = n;
        else delete storeObj[r.name];
        onChange();
      });
      el.appendChild(row);
    }
  }

  function renderUnlockedShips() {
    const container = document.getElementById("unlocked-ships-container");
    container.innerHTML = "";

    for (let realm = 1; realm <= 4; realm++) {
      const shipsInRealm = DATA.ships.filter((s) => s.realm === realm);
      const row = document.createElement("div");
      row.className = "unlock-realm-row";

      const tag = document.createElement("span");
      tag.className = `realm-tag r${realm}`;
      tag.textContent = `R${realm}`;
      row.appendChild(tag);

      const chips = document.createElement("div");
      chips.className = "unlock-chips";

      for (const s of shipsInRealm) {
        const armed = s.attack > 0;
        const selected = armed && state.unlockedShips.has(s.name);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "ship-chip" + (selected ? " selected" : "") + (!armed ? " unarmed" : "");
        chip.title = armed
          ? `${s.name} — Atk ${fmtExact(s.attack)} | Hull ${fmtExact(s.defense)} | Shd ${fmtExact(s.shield)} | ${prioLabel(s.priority)}`
          : `${s.name} has 0 Attack (non-combat utility ship)`;
        chip.innerHTML = `
          <span>${s.name}</span>
          <span class="chip-role">${prioLabel(s.priority)}</span>
        `;

        if (armed) {
          chip.addEventListener("click", () => {
            if (state.unlockedShips.has(s.name)) state.unlockedShips.delete(s.name);
            else state.unlockedShips.add(s.name);
            saveUnlocked();
            renderUnlockedShips();
          });
        }
        chips.appendChild(chip);
      }

      row.appendChild(chips);
      container.appendChild(row);
    }

    document.getElementById("unlocked-count-badge").textContent = `${state.unlockedShips.size} ${T("selectedSuffix")}`;
  }

  function updateEnemySummary() {
    let shipTotal = 0;
    let shipTypes = 0;
    for (const k in state.enemyShips) {
      if (state.enemyShips[k] > 0) {
        shipTotal += state.enemyShips[k];
        shipTypes++;
      }
    }
    let defTotal = 0;
    let defTypes = 0;
    for (const k in state.enemyDefenses) {
      if (state.enemyDefenses[k] > 0) {
        defTotal += state.enemyDefenses[k];
        defTypes++;
      }
    }

    const summary = document.getElementById("enemy-summary-line");
    if (shipTotal === 0 && defTotal === 0) {
      summary.textContent = T("noEnemyYet");
    } else {
      const parts = [];
      if (shipTotal > 0) parts.push(`${fmtExact(shipTotal)} ${T("shipsWord")} (${shipTypes} ${T("typesWord")})`);
      if (defTotal > 0) parts.push(`${fmtExact(defTotal)} ${T("defensesWord")} (${defTypes} ${T("typesWord")})`);
      summary.textContent = T("targetPrefix") + parts.join(" + ");
    }

    document.getElementById("enemy-defenses-count").textContent = fmtExact(defTotal);
    updateTechBadges();
  }

  function updateTechBadges() {
    const sumLevels = (obj) => Object.values(obj).reduce((a, b) => a + (Number(b) || 0), 0);
    const eLvl = sumLevels(state.enemyTech);
    const aLvl = sumLevels(state.attackerTech);
    document.getElementById("enemy-tech-count").textContent = eLvl > 0 ? `${eLvl} ${T("totalLvls")}` : T("lvl0");
    document.getElementById("attacker-tech-count").textContent = aLvl > 0 ? `${aLvl} ${T("totalLvls")}` : T("lvl0");
  }

  function formatFleetList(fleetObj) {
    return Object.entries(fleetObj)
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${fmtExact(v)} ${k}`)
      .join(" + ");
  }

  function renderBattleLog(battleResult, title) {
    if (!battleResult || !battleResult.roundsLog || battleResult.roundsLog.length === 0) {
      return "";
    }
    const roundsHtml = battleResult.roundsLog
      .map((r) => {
        const atkLossStr = Object.keys(r.atkLosses).length
          ? `<span class="loss-text">Lost: ${formatFleetList(r.atkLosses)}</span>`
          : `<span class="muted">No losses</span>`;
        const atkRepStr = Object.keys(r.atkRepaired || {}).length
          ? ` · <span class="repair-text">Repaired: ${formatFleetList(r.atkRepaired)}</span>`
          : "";
        const defLossesCombined = Object.assign({}, r.defShipLosses, r.defDefenseLosses);
        const defLossStr = Object.keys(defLossesCombined).length
          ? `<span class="loss-text">Destroyed: ${formatFleetList(defLossesCombined)}</span>`
          : `<span class="muted">No losses</span>`;

        return `
          <div class="round-card">
            <div class="round-head">
              <span>Round ${r.round}</span>
              <span class="muted">Atk Dmg ${fmt(r.atkRawDamage)} · Def Dmg ${fmt(r.defRawDamage)}</span>
            </div>
            <div class="round-grid">
              <div>
                <strong>Your Fleet</strong> (Shd absorbed: ${fmt(r.atkShieldAbsorbed)} / ${fmt(r.atkShieldPool)})<br />
                ${atkLossStr}${atkRepStr}
              </div>
              <div>
                <strong>Enemy Target</strong> (Shd absorbed: ${fmt(r.defShieldAbsorbed)} / ${fmt(r.defShieldPool)})<br />
                ${defLossStr}
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <details class="collapsible" open>
        <summary>${title} <span class="count-pill">${battleResult.roundsFought} rounds</span></summary>
        <div>${roundsHtml}</div>
      </details>
    `;
  }

  function renderResourceBreakdown(res) {
    const labels = [
      ["steel", T("resSteel")],
      ["quartz", T("resQuartz")],
      ["gas", T("resGas")],
      ["silicium", T("resSilicium")],
      ["iridium", T("resIridium")],
      ["elerium", T("resElerium")],
    ];
    return labels
      .filter(([k]) => (res[k] || 0) > 0)
      .map(([k, lbl]) => `<span class="res-item">${lbl}: <strong>${fmt(res[k])}</strong></span>`)
      .join("");
  }

  function renderHeroCard(sol, worstLog, goal, title, extraClass, idPrefix, ownedStatus) {
    const ev = sol.evaluation;
    const hasOwnedMode = ownedStatus && ownedStatus !== "none";
    const addEntries = Object.entries(sol.additional || {}).filter(([, v]) => v > 0);
    const ownedEntries = Object.entries(sol.ownedUsed || {}).filter(([, v]) => v > 0);

    let pillsBlockHtml = "";
    const makeWebPill = (name, qty, extraClass, prefix) => {
      const rawNum = Math.round(qty);
      return `
        <div class="fleet-pill ${extraClass || ""}" data-copy-num="${rawNum}" title="Click to copy ${rawNum}">
          <span class="qty">${prefix || ""}${fmtExact(rawNum)}×</span>
          <span class="name">${name}</span>
        </div>
      `;
    };
    if (hasOwnedMode && ownedStatus === "needs_more") {
      const addPills = addEntries.map(([name, qty]) => makeWebPill(name, qty, "pill-build", "+")).join("");
      const ownedPills = ownedEntries.map(([name, qty]) => makeWebPill(name, qty, "pill-owned", "")).join("");
      pillsBlockHtml = `
        <div>
          <div class="pill-group-label">Additional Ships to Build (click any ship to copy number)</div>
          <div class="fleet-pills">${addPills}</div>
        </div>
        <div>
          <div class="pill-group-label">Combined With Your Owned Ships</div>
          <div class="fleet-pills">${ownedPills}</div>
        </div>
      `;
    } else {
      const pillClass = hasOwnedMode && ownedStatus === "sufficient" ? "pill-owned" : "";
      const fleetPillsHtml = Object.entries(sol.fleet)
        .map(([name, qty]) => makeWebPill(name, qty, pillClass, ""))
        .join("");
      pillsBlockHtml = `<div class="fleet-pills">${fleetPillsHtml}</div>`;
    }

    const goalBadge =
      goal === "flawless"
        ? `<span class="badge-success">${T("badgeFlawless")}</span>`
        : `<span class="badge-success">${T("badgeWin100")}</span>`;

    const flawlessExtra =
      goal !== "flawless" && ev.flawlessRate === 1
        ? `<span class="badge-info">${T("badgeZeroLosses")}</span>`
        : "";

    const costLabel =
      hasOwnedMode && ownedStatus === "needs_more"
        ? T("statAddBuildCost")
        : hasOwnedMode && ownedStatus === "sufficient"
          ? T("statBuildCostNeeded")
          : T("statWeightedCost");
    const costDisplay =
      hasOwnedMode && ownedStatus === "needs_more"
        ? fmt((sol.additionalCostInfo || sol.costInfo).weightedTotal)
        : hasOwnedMode && ownedStatus === "sufficient"
          ? T("allOwnedZero")
          : fmt(sol.costInfo.weightedTotal);
    const resToShow =
      hasOwnedMode && ownedStatus === "needs_more" && sol.additionalCostInfo
        ? sol.additionalCostInfo.resources
        : sol.costInfo.resources;

    return `
      <div class="hero-result ${extraClass || ""}">
        <div class="hero-top">
          <h3>${title}</h3>
          <div class="hero-badges">
            ${goalBadge}
            ${flawlessExtra}
            <span class="badge-info">${sol.kind === "mixed" ? T("badgeMixed") : T("badgeSingle")}</span>
          </div>
        </div>
        ${pillsBlockHtml}
        <div class="stats-strip">
          <div class="stat-box">
            <div class="stat-label">${costLabel}</div>
            <div class="stat-value">${costDisplay}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${T("statExpectedLosses")}</div>
            <div class="stat-value">${ev.avgLossCount < 0.05 ? `0 ${T("shipsWord")}` : `${fmt(ev.avgLossCount)} ${T("shipsWord")} (${fmt(ev.avgLossWeighted)})`}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${T("statWorstLosses")}</div>
            <div class="stat-value">${worstLog.attackerLostCount === 0 ? T("noneWord") : formatFleetList(worstLog.attackerLost)}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">${T("statCargoFuel")}</div>
            <div class="stat-value">${fmt(sol.costInfo.cargoTotal)} / ${fmt(sol.costInfo.fuelTotal)}</div>
          </div>
        </div>
        <div class="res-strip">${renderResourceBreakdown(resToShow)}</div>
        <div class="hero-actions">
          <button id="${idPrefix}-copy" class="btn btn-secondary btn-sm">${T("btnCopyTotal")}</button>
          <button id="${idPrefix}-sandbox" class="btn btn-secondary btn-sm">${T("btnTestSandbox")}</button>
          <button id="${idPrefix}-cal" class="btn btn-ghost btn-sm">${T("btnCopyCal")}</button>
        </div>
      </div>
    `;
  }

  function renderComparisonTable(title, solutions, bestSol, rowOffset, rowsOut, ownedMode) {
    if (!solutions || solutions.length === 0) return "";
    const rowsHtml = solutions
      .map((sol) => {
        const idx = rowsOut.length;
        rowsOut.push(sol);
        const isBest = sol === bestSol;
        const displayFleet = ownedMode ? "+ " + formatFleetList(sol.additional) : formatFleetList(sol.fleet);
        const cInfo = ownedMode && sol.additionalCostInfo ? sol.additionalCostInfo : sol.costInfo;
        return `
          <tr class="${isBest ? "best-row" : ""}">
            <td><strong>${displayFleet}</strong></td>
            <td class="num">${fmt(cInfo.weightedTotal)}</td>
            <td class="num">${fmt(cInfo.rawTotal)}</td>
            <td class="num">${sol.evaluation.avgLossCount < 0.05 ? "0" : `${fmt(sol.evaluation.avgLossCount)} (${fmt(sol.evaluation.avgLossWeighted)})`}</td>
            <td class="num">
              <button class="btn btn-ghost btn-sm btn-load-alt" data-alt-idx="${idx}">Sandbox</button>
            </td>
          </tr>
        `;
      })
      .join("");

    return `
      <div class="table-card">
        <h4>${title}</h4>
        <table class="comp-table">
          <thead>
            <tr>
              <th>${ownedMode ? T("thAddBuild") : T("thFleetComp")}</th>
              <th class="num">${ownedMode ? T("thBuildCostW") : T("thWeightedCost")}</th>
              <th class="num">${ownedMode ? T("thBuildRes") : T("thRawRes")}</th>
              <th class="num">${T("thAvgLosses")}</th>
              <th class="num">${T("thAction")}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
  }

  function renderOptimizerResults(res) {
    const container = document.getElementById("optimizer-results");
    if (!res.ok) {
      container.innerHTML = `<div class="error-box">${res.error}</div>`;
      return;
    }

    state.lastSolution = res;
    const best = res.best;
    const worst = res.bestWorstLog;
    const ownedStatus = res.ownedStatus || "none";
    const isAddOnMode = ownedStatus === "needs_more";

    let ownedBannerHtml = "";
    if (ownedStatus === "sufficient") {
      ownedBannerHtml = `
        <div class="owned-banner sufficient">
          <span>${T("bannerSufficient")}</span>
        </div>
      `;
    } else if (ownedStatus === "needs_more" && res.ownedAloneEval) {
      const curWin = (res.ownedAloneEval.winRate * 100).toFixed(1);
      const curFlaw = (res.ownedAloneEval.flawlessRate * 100).toFixed(1);
      const bannerMsg =
        res.goal === "flawless"
          ? T("bannerNeedsMoreFlaw", { win: curWin, flaw: curFlaw })
          : T("bannerNeedsMoreWin", { win: curWin });
      ownedBannerHtml = `
        <div class="owned-banner needs-more">
          <span>${bannerMsg}</span>
        </div>
      `;
    }

    const allRowSolutions = [];
    const mixedTableHtml = renderComparisonTable(
      isAddOnMode ? T("tblMixedReinf") : T("tblMixed"),
      res.mixedSolutions,
      best,
      0,
      allRowSolutions,
      isAddOnMode
    );
    const singleTableHtml = renderComparisonTable(
      isAddOnMode ? T("tblSingleReinf") : T("tblSingle"),
      res.singleSolutions,
      best,
      allRowSolutions.length,
      allRowSolutions,
      isAddOnMode
    );

    const showAllSelectedCard = res.allSelectedMix && res.allSelectedMix !== best;
    const showSeparateMixedHero =
      res.bestMixed && res.bestMixed !== best && res.bestMixed !== res.allSelectedMix;

    const bestTitle =
      ownedStatus === "sufficient"
        ? best.allSelected
          ? T("heroAllOwned")
          : T("heroOwnedSubset")
        : isAddOnMode
          ? T("heroBestReinf")
          : T("heroBestOverall");

    const mixedTitle =
      ownedStatus === "sufficient"
        ? T("heroSmallerSubset")
        : isAddOnMode
          ? T("heroBestMixedReinf")
          : T("heroBestMixed");

    container.innerHTML = `
      ${ownedBannerHtml}
      ${
        showAllSelectedCard
          ? renderHeroCard(
              res.allSelectedMix,
              res.allSelectedMixWorstLog,
              res.goal,
              isAddOnMode ? T("heroAllSelReinf") : T("heroAllSelScratch"),
              "hero-mixed",
              "hero-all-sel",
              ownedStatus
            )
          : ""
      }
      ${renderHeroCard(best, worst, res.goal, bestTitle, "", "hero-best", ownedStatus)}
      ${
        showSeparateMixedHero
          ? renderHeroCard(
              res.bestMixed,
              res.bestMixedWorstLog,
              res.goal,
              mixedTitle,
              "hero-mixed",
              "hero-mixed",
              ownedStatus
            )
          : ""
      }
      ${mixedTableHtml}
      ${singleTableHtml}
      ${renderBattleLog(worst, T("logBestTitle"))}
    `;

    const buildWebCalibration = (sol, worstLog) =>
      JSON.stringify(
        {
          source: "web-app",
          goal: res.goal,
          ownedStatus: res.ownedStatus,
          attacker: {
            sentFleet: sol.fleet,
            owned: state.ownedShips,
            tech: state.attackerTech,
          },
          defender: {
            ships: state.enemyShips,
            defenses: state.enemyDefenses,
            tech: state.enemyTech,
          },
          ourSimWorstCase: {
            winner: worstLog.winner,
            rounds: worstLog.roundsFought,
            lostCount: worstLog.attackerLostCount,
            lost: worstLog.attackerLost,
            roundsLog: (worstLog.roundsLog || []).map((r) => ({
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

    const bindHeroActions = (prefix, sol, worstLog) => {
      const copyBtn = document.getElementById(`${prefix}-copy`);
      const sbBtn = document.getElementById(`${prefix}-sandbox`);
      const calBtn = document.getElementById(`${prefix}-cal`);
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          navigator.clipboard?.writeText(formatFleetList(sol.fleet)).catch(() => {});
          copyBtn.textContent = "Copied!";
          setTimeout(() => (copyBtn.textContent = "Copy Total Fleet"), 1400);
        });
      }
      if (sbBtn) {
        sbBtn.addEventListener("click", () => loadIntoSandbox(sol.fleet));
      }
      if (calBtn) {
        calBtn.addEventListener("click", () => {
          navigator.clipboard?.writeText(buildWebCalibration(sol, worstLog)).catch(() => {});
          calBtn.textContent = "✓ Copied Data!";
          setTimeout(() => (calBtn.textContent = "Copy Calibration Data"), 1400);
        });
      }
    };

    if (showAllSelectedCard) {
      bindHeroActions("hero-all-sel", res.allSelectedMix, res.allSelectedMixWorstLog);
    }
    bindHeroActions("hero-best", best, worst);
    if (showSeparateMixedHero) {
      bindHeroActions("hero-mixed", res.bestMixed, res.bestMixedWorstLog);
    }

    container.querySelectorAll(".fleet-pill[data-copy-num]").forEach((pill) => {
      pill.addEventListener("click", () => {
        const num = pill.getAttribute("data-copy-num");
        navigator.clipboard?.writeText(num).catch(() => {});
        const qtyEl = pill.querySelector(".qty");
        if (qtyEl) {
          const orig = qtyEl.textContent;
          pill.classList.add("copied");
          qtyEl.textContent = "✓ Copied";
          setTimeout(() => {
            pill.classList.remove("copied");
            qtyEl.textContent = orig;
          }, 850);
        }
      });
    });

    container.querySelectorAll(".btn-load-alt").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.altIdx);
        if (allRowSolutions[idx]) loadIntoSandbox(allRowSolutions[idx].fleet);
      });
    });
  }

  function loadIntoSandbox(fleetObj) {
    state.sandboxShips = Object.assign({}, fleetObj);
    renderUnitGrid("sandbox-ships-grid", DATA.ships, state.sandboxShips, "ship", "all");
    switchTab("sandbox");
    runSandboxSimulation();
  }

  function runSandboxSimulation() {
    const container = document.getElementById("sandbox-results");
    const hasAtk = Object.values(state.sandboxShips).some((v) => v > 0);
    const hasDef =
      Object.values(state.enemyShips).some((v) => v > 0) ||
      Object.values(state.enemyDefenses).some((v) => v > 0);

    if (!hasAtk || !hasDef) {
      container.innerHTML = `<div class="error-box">Enter both your attacking fleet and at least one enemy ship or defense.</div>`;
      return;
    }

    const attackerSpec = { ships: state.sandboxShips, tech: state.attackerTech };
    const defenderSpec = {
      ships: state.enemyShips,
      defenses: state.enemyDefenses,
      tech: state.enemyTech,
    };

    const evalRes = ENGINE.evaluateFleet(attackerSpec, defenderSpec, {
      trials: 100,
      goal: "win100",
      data: DATA,
    });
    const worstLog = ENGINE.simulateBattle(attackerSpec, defenderSpec, {
      mode: "worstCase",
      data: DATA,
      recordLog: true,
    });
    const avgLog = ENGINE.simulateBattle(attackerSpec, defenderSpec, {
      mode: "average",
      data: DATA,
      recordLog: true,
    });

    const winPct = (evalRes.winRate * 100).toFixed(1);
    const flawlessPct = (evalRes.flawlessRate * 100).toFixed(1);
    const badgeClass =
      evalRes.winRate === 1 ? "badge-success" : evalRes.winRate >= 0.5 ? "badge-warn" : "badge-danger";

    container.innerHTML = `
      <div class="hero-result">
        <div class="hero-top">
          <h3>Simulation Result (100 Monte Carlo + Worst-Case)</h3>
          <div class="hero-badges">
            <span class="${badgeClass}">${winPct}% Win Rate</span>
            <span class="badge-info">${flawlessPct}% Flawless</span>
          </div>
        </div>
        <div class="stats-strip">
          <div class="stat-box">
            <div class="stat-label">Avg Rounds</div>
            <div class="stat-value">${evalRes.avgRounds.toFixed(1)}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Avg Ship Losses</div>
            <div class="stat-value">${evalRes.avgLossCount.toFixed(1)} ships</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Worst-Case Outcome</div>
            <div class="stat-value">${worstLog.winner.toUpperCase()}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Fleet Weighted Cost</div>
            <div class="stat-value">${fmt(worstLog.fleetCost.weightedTotal)}</div>
          </div>
        </div>
      </div>
      ${renderBattleLog(avgLog, "Average Roll Breakdown")}
      ${renderBattleLog(worstLog, "Worst-Case Roll Breakdown")}
    `;
  }

  function switchTab(tabName) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const active = b.dataset.tab === tabName;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
    const isCombat = tabName === "optimizer" || tabName === "sandbox";
    const combatWs = document.getElementById("combat-workspace");
    if (combatWs) combatWs.hidden = !isCombat;

    document.querySelectorAll(".cargo-workspace").forEach((ws) => {
      const active = !isCombat && ws.id === `tab-${tabName}`;
      ws.hidden = !active;
      ws.classList.toggle("active", active);
    });

    document.querySelectorAll("#combat-workspace .tab-content").forEach((c) => {
      c.classList.toggle("active", isCombat && c.id === `tab-${tabName}`);
    });
  }

  let solverWorker = null;
  let workerReqId = 0;
  const workerPending = new Map();

  function getSolverWorker() {
    if (solverWorker) return solverWorker;
    if (typeof Worker === "undefined" || window.location.protocol === "file:") return null;
    try {
      const w = new Worker("solver-worker.js");
      w.onmessage = (e) => {
        const { id, ok, result, error } = e.data || {};
        const cb = workerPending.get(id);
        if (!cb) return;
        workerPending.delete(id);
        if (ok) cb.resolve(result);
        else cb.reject(new Error(error || "Worker error"));
      };
      w.onerror = () => {
        // Fallback cleanly if worker fails to load
        solverWorker = null;
        for (const [, cb] of workerPending) cb.reject(new Error("Worker failed"));
        workerPending.clear();
      };
      solverWorker = w;
      return w;
    } catch {
      return null;
    }
  }

  function runInWorkerOrFallback(action, payload, fallbackFn) {
    const w = getSolverWorker();
    if (!w) {
      return new Promise((resolve, reject) => {
        setTimeout(() => {
          try {
            resolve(fallbackFn());
          } catch (err) {
            reject(err);
          }
        }, 15);
      });
    }
    return new Promise((resolve, reject) => {
      const id = ++workerReqId;
      workerPending.set(id, { resolve, reject });
      w.postMessage({ id, action, payload });
    }).catch(() => fallbackFn());
  }

  function bindEvents() {
    // Language switcher
    document.querySelectorAll(".lang-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextLang = btn.dataset.lang;
        if (nextLang !== "en" && nextLang !== "fr") return;
        state.lang = nextLang;
        try {
          localStorage.setItem(STORAGE_KEY_LANG, nextLang);
        } catch {}
        applyLanguage();
      });
    });

    // Tabs
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Enemy realm filter
    document.querySelectorAll("#enemy-ship-realm-filter .pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#enemy-ship-realm-filter .pill").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.enemyRealmFilter = btn.dataset.realm;
        renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", state.enemyRealmFilter);
      });
    });

    // Unlocked presets
    document.querySelectorAll(".preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.preset;
        state.unlockedShips.clear();
        DATA.ships.forEach((s) => {
          if (s.attack <= 0) return;
          if (p === "r1" && s.realm === 1) state.unlockedShips.add(s.name);
          else if (p === "r12" && s.realm <= 2) state.unlockedShips.add(s.name);
          else if (p === "r123" && s.realm <= 3) state.unlockedShips.add(s.name);
          else if (p === "all-combat" && s.category === "Combat") state.unlockedShips.add(s.name);
          else if (p === "all") state.unlockedShips.add(s.name);
        });
        saveUnlocked();
        renderUnlockedShips();
      });
    });

    // Parse scout report paste
    document.getElementById("btn-parse-scout").addEventListener("click", () => {
      const txt = document.getElementById("scout-paste-input").value;
      const parsed = OPT.parseScoutReportText(txt, DATA);
      const status = document.getElementById("parse-status");
      if (parsed.matchedCount === 0) {
        status.textContent = "No recognized ships, defenses, or research found.";
        status.style.color = "var(--warn)";
        return;
      }
      const hasShipsOrDefs =
        Object.keys(parsed.ships).length > 0 || Object.keys(parsed.defenses).length > 0;
      const hasTech = Object.keys(parsed.tech || {}).length > 0;

      if (hasShipsOrDefs) {
        state.enemyShips = Object.assign({}, parsed.ships);
        state.enemyDefenses = Object.assign({}, parsed.defenses);
        renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", state.enemyRealmFilter);
        renderUnitGrid("enemy-defenses-grid", DATA.defenses, state.enemyDefenses, "defense", "all");
        if (Object.keys(state.enemyDefenses).length > 0) {
          document.getElementById("enemy-defenses-section").open = true;
        }
      }
      if (hasTech) {
        state.enemyTech = Object.assign({}, parsed.tech);
        renderTechGrid("enemy-tech-grid", state.enemyTech, updateTechBadges);
        document.getElementById("enemy-tech-section").open = true;
      }
      updateEnemySummary();
      const parts = [];
      const shipCnt = Object.keys(parsed.ships).length;
      const defCnt = Object.keys(parsed.defenses).length;
      const techCnt = Object.keys(parsed.tech || {}).length;
      if (shipCnt > 0) parts.push(`${shipCnt} ships`);
      if (defCnt > 0) parts.push(`${defCnt} defenses`);
      if (techCnt > 0) parts.push(`${techCnt} techs`);
      const skipNote = parsed.skippedProtected > 0 ? ` (skipped ${parsed.skippedProtected} protected)` : "";
      status.textContent = `Parsed ${parts.join(", ")}!${skipNote}`;
      status.style.color = "var(--success)";
    });

    // Sample scout report
    document.getElementById("btn-sample-scout").addEventListener("click", () => {
      state.enemyShips = { Kamikaze: 150, Fighter: 40, Battleship: 5 };
      state.enemyDefenses = { "Rocket Turret": 30, "Small Shield Dome": 1 };
      renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", state.enemyRealmFilter);
      renderUnitGrid("enemy-defenses-grid", DATA.defenses, state.enemyDefenses, "defense", "all");
      document.getElementById("enemy-defenses-section").open = true;
      updateEnemySummary();
    });

    // Clear enemy
    document.getElementById("btn-clear-enemy").addEventListener("click", () => {
      state.enemyShips = {};
      state.enemyDefenses = {};
      state.enemyTech = {};
      document.getElementById("scout-paste-input").value = "";
      document.getElementById("parse-status").textContent = "";
      renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", state.enemyRealmFilter);
      renderUnitGrid("enemy-defenses-grid", DATA.defenses, state.enemyDefenses, "defense", "all");
      renderTechGrid("enemy-tech-grid", state.enemyTech, updateTechBadges);
      updateEnemySummary();
    });

    // Clear owned ships
    document.getElementById("btn-clear-owned").addEventListener("click", () => {
      state.ownedShips = {};
      saveOwnedShips();
      renderUnitGrid("owned-ships-grid", DATA.ships, state.ownedShips, "ship", "all", () => {
        saveOwnedShips();
        updateOwnedBadge();
      });
      updateOwnedBadge();
    });

    // Solve minimum fleet (runs in Web Worker on web so UI never freezes!)
    document.getElementById("btn-solve").addEventListener("click", () => {
      const goal = document.getElementById("opt-goal").value;
      const metric = document.getElementById("opt-metric").value;
      const includeMixed = document.getElementById("opt-allow-mixed").checked;
      const useOwned = document.getElementById("opt-use-owned").checked;

      const btn = document.getElementById("btn-solve");
      btn.disabled = true;
      btn.textContent = "Calculating...";

      const defenderSpec = {
        ships: state.enemyShips,
        defenses: state.enemyDefenses,
        tech: state.enemyTech,
      };
      const allowedShips = Array.from(state.unlockedShips);
      const options = {
        goal,
        metric,
        includeMixed,
        ownedShips: useOwned ? state.ownedShips : null,
        verifyTrials: 25,
      };

      runInWorkerOrFallback(
        "solve",
        { defenderSpec, allowedShips, attackerTech: state.attackerTech, options },
        () =>
          OPT.findMinimumFleet(
            defenderSpec,
            allowedShips,
            state.attackerTech,
            Object.assign({}, options, { data: DATA, engine: ENGINE })
          )
      )
        .then((res) => renderOptimizerResults(res))
        .catch((err) => {
          document.getElementById("optimizer-results").innerHTML = `<div class="error-box">Calculation error: ${err.message}</div>`;
        })
        .finally(() => {
          btn.disabled = false;
          btn.textContent = "Find Minimum Fleet";
        });
    });

    // Sandbox buttons
    document.getElementById("btn-run-sandbox").addEventListener("click", runSandboxSimulation);
    document.getElementById("btn-clear-sandbox").addEventListener("click", () => {
      state.sandboxShips = {};
      renderUnitGrid("sandbox-ships-grid", DATA.ships, state.sandboxShips, "ship", "all");
    });
  }

  function init() {
    loadSavedPrefs();
    if (DATA.synced_at) {
      const dateStr = DATA.synced_at.split("T")[0];
      document.getElementById("wiki-sync-badge").textContent = `Wiki synced ${dateStr}`;
    }
    renderUnitGrid("enemy-ships-grid", DATA.ships, state.enemyShips, "ship", "all");
    renderUnitGrid("enemy-defenses-grid", DATA.defenses, state.enemyDefenses, "defense", "all");
    renderUnitGrid("owned-ships-grid", DATA.ships, state.ownedShips, "ship", "all", () => {
      saveOwnedShips();
      updateOwnedBadge();
    });
    renderUnitGrid("sandbox-ships-grid", DATA.ships, state.sandboxShips, "ship", "all");
    renderTechGrid("enemy-tech-grid", state.enemyTech, updateTechBadges);
    renderTechGrid("attacker-tech-grid", state.attackerTech, () => {
      saveAttackerTech();
      updateTechBadges();
    });
    renderUnlockedShips();
    updateOwnedBadge();
    updateEnemySummary();
    bindEvents();
    applyLanguage();
  }

  init();
})();
