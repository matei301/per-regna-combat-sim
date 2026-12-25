// Per Regna — Ship Build Resource & Cargo Calculator Tab
(function (root) {
  'use strict';

  function parseQuantity(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0;
    if (typeof raw !== 'string') return 0;
    const cleaned = raw.trim().replace(/,/g, '').replace(/\s+/g, '');
    if (!cleaned) return 0;
    const match = cleaned.match(/^(\d+(?:\.\d+)?)([kmbqt])?$/i);
    if (!match) {
      const n = Number(cleaned);
      return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
    }
    const base = parseFloat(match[1]);
    const suffix = (match[2] || '').toLowerCase();
    const mult =
      suffix === 'k' ? 1e3 :
      suffix === 'm' ? 1e6 :
      suffix === 'b' ? 1e9 :
      suffix === 't' ? 1e12 :
      suffix === 'q' ? 1e15 : 1;
    return Math.max(0, Math.floor(base * mult));
  }

  function calculateShipBuildCost(ships, quantities, CALC) {
    const totals = CALC.emptyResourceMap();
    const rows = [];
    let grandTotal = 0;
    let totalShips = 0;

    for (const ship of ships) {
      const qty = Math.max(0, Math.floor(Number(quantities[ship.name]) || 0));
      if (qty <= 0) continue;

      const costs = CALC.emptyResourceMap();
      let rowTotal = 0;
      for (const key of CALC.RESOURCE_KEYS) {
        const unitCost = Number(ship.cost && ship.cost[key]) || 0;
        if (unitCost > 0) {
          const val = unitCost * qty;
          costs[key] = val;
          totals[key] += val;
          rowTotal += val;
        }
      }
      grandTotal += rowTotal;
      totalShips += qty;
      rows.push({ ship, qty, costs, total: rowTotal });
    }

    return {
      rows,
      totals,
      grandTotal,
      totalShips,
      overflow: !Number.isFinite(grandTotal),
    };
  }

  root.ShipCargoCalc = {
    parseQuantity,
    calculateShipBuildCost,
  };

  function initUI() {
    const DATA = root.PER_REGNA_DATA;
    const CALC = root.BuildingCargoCalc;
    const container = document.getElementById('tab-ship-cargo');
    if (!DATA || !DATA.ships || !CALC || !container) return;

    const PRIMARY_HAULERS = ['Cargo Ship', 'Freighter', 'Megahauler'];
    const SHARED_STORAGE_KEY = 'pr_building_cargo_calc_v1';
    const SHIP_STORAGE_KEY = 'pr_ship_cargo_calc_v1';

    function loadSharedPrefs() {
      try {
        const saved = JSON.parse(localStorage.getItem(SHARED_STORAGE_KEY) || '{}');
        return {
          selectedShipName: saved.selectedShipName || 'Freighter',
          tradeNetworksLvl: Number(saved.tradeNetworksLvl) || 0,
          galacticCommerceLvl: Number(saved.galacticCommerceLvl) || 0,
          extraBonusPct: Number(saved.extraBonusPct) || 0,
          combineTabs: saved.combineTabs !== false,
        };
      } catch (_) {
        return {
          selectedShipName: 'Freighter',
          tradeNetworksLvl: 0,
          galacticCommerceLvl: 0,
          extraBonusPct: 0,
          combineTabs: true,
        };
      }
    }

    function saveSharedPrefs(partial) {
      try {
        const existing = JSON.parse(localStorage.getItem(SHARED_STORAGE_KEY) || '{}');
        const next = { ...existing, ...partial };
        localStorage.setItem(SHARED_STORAGE_KEY, JSON.stringify(next));
      } catch (_) {}
      root.dispatchEvent(new CustomEvent('pr-cargo-prefs-changed', { detail: { source: 'ship-cargo', ...partial } }));
    }

    function loadShipState() {
      const shared = loadSharedPrefs();
      try {
        const saved = JSON.parse(localStorage.getItem(SHIP_STORAGE_KEY) || '{}');
        return {
          realmFilter: saved.realmFilter || 'all',
          search: '',
          quantities: saved.quantities && typeof saved.quantities === 'object' ? saved.quantities : {},
          ...shared,
        };
      } catch (_) {
        return {
          realmFilter: 'all',
          search: '',
          quantities: {},
          ...shared,
        };
      }
    }

    let state = loadShipState();

    function saveShipQuantities() {
      try {
        localStorage.setItem(
          SHIP_STORAGE_KEY,
          JSON.stringify({
            realmFilter: state.realmFilter,
            quantities: state.quantities,
          })
        );
      } catch (_) {}
    }

    const els = {
      realmFilter: document.getElementById('ship-cargo-realm-filter'),
      btnClear: document.getElementById('ship-cargo-btn-clear'),
      searchInput: document.getElementById('ship-cargo-search'),
      selectedSummary: document.getElementById('ship-cargo-selected-summary'),
      inputList: document.getElementById('ship-cargo-input-list'),
      selectedShipTag: document.getElementById('ship-cargo-selected-ship-tag'),
      primaryShipsGrid: document.getElementById('ship-cargo-primary-ships-grid'),
      otherShipSelect: document.getElementById('ship-cargo-other-ship-select'),
      cargoMultBadge: document.getElementById('ship-cargo-mult-badge'),
      techTradeNetworks: document.getElementById('sc-tech-trade-networks'),
      techGalacticCommerce: document.getElementById('sc-tech-galactic-commerce'),
      techExtraBonus: document.getElementById('sc-tech-extra-bonus'),
      resultScopeLabel: document.getElementById('sc-result-scope-label'),
      heroShipCount: document.getElementById('sc-hero-ship-count'),
      heroShipName: document.getElementById('sc-hero-ship-name'),
      combineToggle: document.getElementById('sc-combine-toggle'),
      btnCopyShips: document.getElementById('sc-btn-copy-ships'),
      btnCopySummary: document.getElementById('sc-btn-copy-summary'),
      capacityBarFill: document.getElementById('sc-capacity-bar-fill'),
      statTotalCargo: document.getElementById('sc-stat-total-cargo'),
      statPerShip: document.getElementById('sc-stat-per-ship'),
      statFleetCap: document.getElementById('sc-stat-fleet-cap'),
      statSpareCap: document.getElementById('sc-stat-spare-cap'),
      statFillPct: document.getElementById('sc-stat-fill-pct'),
      haulerCompareGrid: document.getElementById('sc-hauler-compare-grid'),
      totalResourcesExact: document.getElementById('sc-total-resources-exact'),
      resourcesGrid: document.getElementById('sc-resources-grid'),
      breakdownCount: document.getElementById('sc-breakdown-count'),
      breakdownThead: document.getElementById('sc-breakdown-thead'),
      breakdownTbody: document.getElementById('sc-breakdown-tbody'),
      toast: document.getElementById('cargo-toast'),
    };

    const allShipsSorted = [...DATA.ships].sort(
      (a, b) => (a.realm || 1) - (b.realm || 1) || a.name.localeCompare(b.name)
    );
    const cargoShips = DATA.ships.filter((s) => (s.cargo || 0) > 0);
    const primaryHaulers = PRIMARY_HAULERS.map((name) => cargoShips.find((s) => s.name === name)).filter(Boolean);
    const otherShips = cargoShips
      .filter((s) => !PRIMARY_HAULERS.includes(s.name))
      .sort((a, b) => b.cargo - a.cargo || a.name.localeCompare(b.name));

    function getShip(name) {
      return cargoShips.find((s) => s.name === name) || primaryHaulers[1] || cargoShips[0];
    }

    function getTechState() {
      return {
        tradeNetworksLvl: state.tradeNetworksLvl,
        galacticCommerceLvl: state.galacticCommerceLvl,
        extraBonusPct: state.extraBonusPct,
      };
    }

    function pluralizeShip(name, count) {
      if (count === 1) return name;
      if (name.endsWith('y')) return name.slice(0, -1) + 'ies';
      if (name.endsWith('s')) return name + 'es';
      return name + 's';
    }

    let toastTimer = null;
    function showToast(msg) {
      if (!els.toast) return;
      els.toast.textContent = msg;
      els.toast.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2000);
    }

    async function copyText(text, label) {
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Copied ${label}`);
      } catch (_) {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast(`Copied ${label}`);
      }
    }

    function formatShipUnitCost(ship) {
      return CALC.RESOURCES
        .filter((r) => (ship.cost && ship.cost[r.key] || 0) > 0)
        .map((r) => `${r.short}: ${CALC.formatCompact(ship.cost[r.key])}`)
        .join(' · ');
    }

    function renderOtherShipSelect() {
      els.otherShipSelect.innerHTML = '';
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '— Choose another ship —';
      els.otherShipSelect.appendChild(placeholder);

      for (const s of otherShips) {
        const opt = document.createElement('option');
        opt.value = s.name;
        opt.textContent = `${s.name} (R${s.realm} · ${CALC.formatExact(s.cargo)} base cargo)`;
        els.otherShipSelect.appendChild(opt);
      }
    }

    function renderShipInputList() {
      const q = state.search.trim().toLowerCase();
      const filtered = allShipsSorted.filter((s) => {
        if (state.realmFilter !== 'all' && String(s.realm) !== String(state.realmFilter)) return false;
        if (q && !s.name.toLowerCase().includes(q)) return false;
        return true;
      });

      els.inputList.innerHTML = '';
      for (const ship of filtered) {
        const qty = Number(state.quantities[ship.name]) || 0;
        const row = document.createElement('div');
        row.className = `ship-cargo-row${qty > 0 ? ' has-qty' : ''}`;
        row.innerHTML = `
          <div class="ship-cargo-row-info">
            <div class="ship-cargo-row-name">
              <span class="cargo-realm-badge r${ship.realm}">R${ship.realm}</span>
              <span>${ship.name}</span>
            </div>
            <div class="ship-cargo-row-cost">${formatShipUnitCost(ship)}</div>
          </div>
          <input
            type="text"
            inputmode="decimal"
            class="ship-cargo-qty-input"
            placeholder="0"
            value="${qty > 0 ? qty : ''}"
            aria-label="Quantity of ${ship.name}"
          />
        `;
        const input = row.querySelector('input');
        input.addEventListener('input', () => {
          const parsed = parseQuantity(input.value);
          if (parsed > 0) {
            state.quantities[ship.name] = parsed;
            row.classList.add('has-qty');
          } else {
            delete state.quantities[ship.name];
            row.classList.remove('has-qty');
          }
          saveShipQuantities();
          renderResults();
        });
        input.addEventListener('blur', () => {
          const parsed = parseQuantity(input.value);
          input.value = parsed > 0 ? String(parsed) : '';
        });
        els.inputList.appendChild(row);
      }
    }

    function renderShipCards() {
      const tech = getTechState();
      els.primaryShipsGrid.innerHTML = '';

      for (const ship of primaryHaulers) {
        const eff = CALC.getEffectiveCargo(ship.cargo, tech);
        const isActive = state.selectedShipName === ship.name;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `cargo-ship-card${isActive ? ' active' : ''}`;
        btn.innerHTML = `
          <div class="cargo-ship-card-top">
            <span class="cargo-ship-card-name">${ship.name}</span>
            <span class="cargo-realm-badge r${ship.realm}">R${ship.realm}</span>
          </div>
          <div class="cargo-ship-card-base">Base: ${CALC.formatExact(ship.cargo)}</div>
          <div class="cargo-ship-card-eff">${CALC.formatExact(eff)} / ship</div>
        `;
        btn.addEventListener('click', () => {
          state.selectedShipName = ship.name;
          els.otherShipSelect.value = '';
          saveSharedPrefs({ selectedShipName: ship.name });
          renderShipCards();
          renderResults();
        });
        els.primaryShipsGrid.appendChild(btn);
      }

      const isOther = otherShips.some((s) => s.name === state.selectedShipName);
      els.otherShipSelect.value = isOther ? state.selectedShipName : '';
    }

    function addResourceMaps(a, b) {
      const out = CALC.emptyResourceMap();
      for (const key of CALC.RESOURCE_KEYS) {
        out[key] = (Number(a && a[key]) || 0) + (Number(b && b[key]) || 0);
      }
      return out;
    }

    function renderBreakdownTable(buildRes, combinedTotals, combinedGrandTotal, bldgExtra) {
      const activeResources = CALC.RESOURCES.filter((r) => (combinedTotals[r.key] || 0) > 0);
      const cols = activeResources.length > 0 ? activeResources : CALC.RESOURCES.slice(0, 3);

      const headerCells = [
        `<th>Ship</th>`,
        `<th>Qty</th>`,
        ...cols.map((r) => `<th style="color:${r.color}">${r.label}</th>`),
        `<th>Total</th>`,
      ];
      els.breakdownThead.innerHTML = `<tr>${headerCells.join('')}</tr>`;
      els.breakdownTbody.innerHTML = '';

      els.breakdownCount.textContent = `${CALC.formatCompact(buildRes.totalShips)} ship${buildRes.totalShips === 1 ? '' : 's'}`;

      if (buildRes.rows.length === 0 && !(bldgExtra && bldgExtra.grandTotal > 0)) {
        const emptyTr = document.createElement('tr');
        emptyTr.innerHTML = `<td colspan="${cols.length + 3}" style="text-align:center;color:var(--text-muted);padding:16px;">Enter ship quantities on the left to see resource breakdown.</td>`;
        els.breakdownTbody.appendChild(emptyTr);
        return;
      }

      for (const row of buildRes.rows) {
        const tr = document.createElement('tr');
        tr.innerHTML = [
          `<td>${row.ship.name}</td>`,
          `<td>${CALC.formatExact(row.qty)}</td>`,
          ...cols.map((r) => `<td>${CALC.formatExact(row.costs[r.key] || 0)}</td>`),
          `<td>${CALC.formatExact(row.total)}</td>`,
        ].join('');
        els.breakdownTbody.appendChild(tr);
      }

      if (bldgExtra && bldgExtra.grandTotal > 0) {
        const bTr = document.createElement('tr');
        bTr.innerHTML = [
          `<td style="color:var(--accent)">+ Building Cargo (${bldgExtra.label || 'Buildings'})</td>`,
          `<td>—</td>`,
          ...cols.map((r) => `<td>${CALC.formatExact(bldgExtra.totals[r.key] || 0)}</td>`),
          `<td>${CALC.formatExact(bldgExtra.grandTotal)}</td>`,
        ].join('');
        els.breakdownTbody.appendChild(bTr);
      }

      const totalTr = document.createElement('tr');
      totalTr.className = 'total-row';
      totalTr.innerHTML = [
        `<td>${bldgExtra && bldgExtra.grandTotal > 0 ? 'Combined Total' : 'Total'}</td>`,
        `<td>${CALC.formatExact(buildRes.totalShips)}</td>`,
        ...cols.map((r) => `<td>${CALC.formatExact(combinedTotals[r.key] || 0)}</td>`),
        `<td>${CALC.formatExact(combinedGrandTotal)}</td>`,
      ].join('');
      els.breakdownTbody.appendChild(totalTr);
    }

    function renderResults(skipBroadcast) {
      const hauler = getShip(state.selectedShipName);
      const tech = getTechState();
      const multInfo = CALC.getCargoMultiplier(tech);
      const buildRes = calculateShipBuildCost(allShipsSorted, state.quantities, CALC);

      if (els.combineToggle) els.combineToggle.checked = state.combineTabs !== false;

      const ownScopeLabel =
        buildRes.rows.length === 0
          ? 'Enter ship quantities on the left'
          : buildRes.rows.length === 1
          ? `${CALC.formatExact(buildRes.rows[0].qty)} × ${buildRes.rows[0].ship.name}`
          : `${buildRes.rows.length} ship types · ${CALC.formatExact(buildRes.totalShips)} total ships`;

      // Publish live Ship Cargo totals for the Building Cargo tab
      root.PR_CARGO_SHARED = root.PR_CARGO_SHARED || {
        building: { totals: CALC.emptyResourceMap(), grandTotal: 0, overflow: false, label: '' },
        ship: { totals: CALC.emptyResourceMap(), grandTotal: 0, overflow: false, label: '' },
      };
      root.PR_CARGO_SHARED.ship = {
        totals: buildRes.totals,
        grandTotal: buildRes.grandTotal,
        overflow: buildRes.overflow,
        label: ownScopeLabel,
      };
      if (!skipBroadcast) {
        root.dispatchEvent(new CustomEvent('pr-cargo-totals-changed', { detail: { source: 'ship-cargo' } }));
      }

      const bldgShared = root.PR_CARGO_SHARED.building;
      const includeBuildings = state.combineTabs !== false && bldgShared && bldgShared.grandTotal > 0;
      const totals = includeBuildings ? addResourceMaps(buildRes.totals, bldgShared.totals) : buildRes.totals;
      const grandTotal = includeBuildings ? buildRes.grandTotal + bldgShared.grandTotal : buildRes.grandTotal;
      const overflow = buildRes.overflow || (includeBuildings && bldgShared.overflow);

      const shipCalc = CALC.calculateShipsNeeded(totals, hauler, tech);

      els.selectedShipTag.textContent = hauler.name;
      els.cargoMultBadge.textContent = `×${multInfo.multiplier.toFixed(2)} (+${multInfo.bonusPct}%)`;
      els.selectedSummary.textContent =
        buildRes.rows.length > 0
          ? `${buildRes.rows.length} type${buildRes.rows.length === 1 ? '' : 's'} · ${CALC.formatCompact(buildRes.totalShips)} ships`
          : '0 ships';

      const scopeLabel = includeBuildings
        ? buildRes.rows.length > 0
          ? `Combined: ${ownScopeLabel} + Building Cargo (${bldgShared.label || 'Buildings'})`
          : `Building Cargo (${bldgShared.label || 'Buildings'}) — enter ships to add`
        : ownScopeLabel;

      els.resultScopeLabel.textContent = scopeLabel;
      els.heroShipCount.textContent = overflow ? '∞' : CALC.formatExact(shipCalc.shipsNeeded);
      els.heroShipName.textContent = pluralizeShip(hauler.name, shipCalc.shipsNeeded);

      els.capacityBarFill.style.width = `${shipCalc.fillPct.toFixed(1)}%`;
      els.statTotalCargo.textContent = `${CALC.formatCompact(grandTotal)} (+1% fuel → ${CALC.formatCompact(shipCalc.bufferedCargo)})`;
      els.statPerShip.textContent = CALC.formatExact(shipCalc.effectiveCargo);
      els.statFleetCap.textContent = CALC.formatCompact(shipCalc.totalCapacity);
      els.statSpareCap.textContent = CALC.formatCompact(shipCalc.spareCapacity);
      els.statFillPct.textContent = `${shipCalc.fillPct.toFixed(1)}%`;

      els.haulerCompareGrid.innerHTML = '';
      for (const h of primaryHaulers) {
        const hCalc = CALC.calculateShipsNeeded(totals, h, tech);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `cargo-compare-chip${state.selectedShipName === h.name ? ' active' : ''}`;
        btn.innerHTML = `
          <div class="cargo-compare-chip-name">${h.name}</div>
          <div class="cargo-compare-chip-count">${overflow ? '∞' : CALC.formatExact(hCalc.shipsNeeded)}</div>
          <div class="cargo-compare-chip-cap">${CALC.formatExact(hCalc.effectiveCargo)} / ship</div>
        `;
        btn.addEventListener('click', () => {
          state.selectedShipName = h.name;
          els.otherShipSelect.value = '';
          saveSharedPrefs({ selectedShipName: h.name });
          renderShipCards();
          renderResults();
        });
        els.haulerCompareGrid.appendChild(btn);
      }

      els.totalResourcesExact.textContent = `${CALC.formatExact(grandTotal)} total units`;
      els.resourcesGrid.innerHTML = '';
      for (const r of CALC.RESOURCES) {
        const amount = totals[r.key] || 0;
        const isZero = amount <= 0;
        const resShips = shipCalc.perResourceShips[r.key] || 0;
        const card = document.createElement('div');
        card.className = `cargo-res-card${isZero ? ' zero' : ''}`;
        card.style.setProperty('--res-color', r.color);
        if (!isZero) card.title = `Click to copy exact ${r.label} amount`;
        card.innerHTML = `
          <div class="cargo-res-top">
            <span class="cargo-res-label">${r.label}</span>
            <span class="cargo-res-short">${r.short}</span>
          </div>
          <div class="cargo-res-compact">${CALC.formatCompact(amount)}</div>
          <div class="cargo-res-exact">${CALC.formatExact(amount)}</div>
          <div class="cargo-res-ships">${isZero ? '—' : `${CALC.formatExact(resShips)} ${pluralizeShip(hauler.name, resShips)} alone`}</div>
        `;
        if (!isZero) {
          card.addEventListener('click', () => {
            copyText(String(Math.floor(amount)), `${r.label} (${CALC.formatExact(amount)})`);
          });
        }
        els.resourcesGrid.appendChild(card);
      }

      renderBreakdownTable(buildRes, totals, grandTotal, includeBuildings ? bldgShared : null);

      els.btnCopyShips.onclick = () => {
        copyText(String(shipCalc.shipsNeeded), `${CALC.formatExact(shipCalc.shipsNeeded)} ${pluralizeShip(hauler.name, shipCalc.shipsNeeded)}`);
      };

      els.btnCopySummary.onclick = () => {
        const shipLines = buildRes.rows.map((r) => `${r.ship.name}: ${CALC.formatExact(r.qty)}`);
        const lines = [
          `Per Regna — ${scopeLabel}`,
          ...shipLines,
          `--- Resources ---`,
          ...CALC.RESOURCES
            .filter((r) => (totals[r.key] || 0) > 0)
            .map((r) => `${r.label}: ${CALC.formatExact(totals[r.key])} (${CALC.formatCompact(totals[r.key])})`),
          `Total Cargo: ${CALC.formatExact(grandTotal)} (+1% fuel buffer → ${CALC.formatExact(shipCalc.bufferedCargo)})`,
          `--- Cargo Fleet (TN ${tech.tradeNetworksLvl}, GC ${tech.galacticCommerceLvl}${tech.extraBonusPct ? `, Extra +${tech.extraBonusPct}%` : ''}) ---`,
          `${hauler.name}: ${CALC.formatExact(shipCalc.shipsNeeded)} (${CALC.formatExact(shipCalc.effectiveCargo)}/ship, ${shipCalc.fillPct.toFixed(1)}% full)`,
        ];
        copyText(lines.join('\n'), 'cargo summary');
      };
    }

    function syncTechInputs() {
      els.techTradeNetworks.value = state.tradeNetworksLvl;
      els.techGalacticCommerce.value = state.galacticCommerceLvl;
      els.techExtraBonus.value = state.extraBonusPct;
    }

    function renderAll() {
      syncTechInputs();
      for (const pill of els.realmFilter.querySelectorAll('.pill')) {
        pill.classList.toggle('active', pill.dataset.realm === String(state.realmFilter));
      }
      renderShipInputList();
      renderShipCards();
      renderResults();
    }

    // Events
    els.realmFilter.addEventListener('click', (e) => {
      const btn = e.target.closest('.pill');
      if (!btn) return;
      state.realmFilter = btn.dataset.realm;
      saveShipQuantities();
      for (const pill of els.realmFilter.querySelectorAll('.pill')) {
        pill.classList.toggle('active', pill.dataset.realm === String(state.realmFilter));
      }
      renderShipInputList();
    });

    els.searchInput.addEventListener('input', () => {
      state.search = els.searchInput.value;
      renderShipInputList();
    });

    els.btnClear.addEventListener('click', () => {
      state.quantities = {};
      saveShipQuantities();
      renderShipInputList();
      renderResults();
      showToast('Cleared ship quantities');
    });

    els.otherShipSelect.addEventListener('change', () => {
      if (els.otherShipSelect.value) {
        state.selectedShipName = els.otherShipSelect.value;
        saveSharedPrefs({ selectedShipName: state.selectedShipName });
        renderShipCards();
        renderResults();
      }
    });

    function bindTechInput(inputEl, key) {
      inputEl.addEventListener('input', () => {
        state[key] = Math.max(0, Number(inputEl.value) || 0);
        saveSharedPrefs({ [key]: state[key] });
        renderShipCards();
        renderResults();
      });
    }

    bindTechInput(els.techTradeNetworks, 'tradeNetworksLvl');
    bindTechInput(els.techGalacticCommerce, 'galacticCommerceLvl');
    bindTechInput(els.techExtraBonus, 'extraBonusPct');

    container.querySelectorAll('[data-sc-tech-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.scTechStep;
        const dir = Number(btn.dataset.dir) || 0;
        state[key] = Math.max(0, (Number(state[key]) || 0) + dir);
        saveSharedPrefs({ [key]: state[key] });
        syncTechInputs();
        renderShipCards();
        renderResults();
      });
    });

    if (els.combineToggle) {
      els.combineToggle.addEventListener('change', () => {
        state.combineTabs = els.combineToggle.checked;
        saveSharedPrefs({ combineTabs: state.combineTabs });
        renderResults(true);
      });
    }

    // Sync when Building Cargo tab updates shared cargo prefs
    root.addEventListener('pr-cargo-prefs-changed', (e) => {
      const detail = e.detail || {};
      if (detail.source === 'ship-cargo') return;
      const shared = loadSharedPrefs();
      state.selectedShipName = shared.selectedShipName;
      state.tradeNetworksLvl = shared.tradeNetworksLvl;
      state.galacticCommerceLvl = shared.galacticCommerceLvl;
      state.extraBonusPct = shared.extraBonusPct;
      state.combineTabs = shared.combineTabs;
      syncTechInputs();
      renderShipCards();
      renderResults(true);
    });

    root.addEventListener('pr-cargo-totals-changed', (e) => {
      const detail = e.detail || {};
      if (detail.source === 'ship-cargo') return;
      renderResults(true);
    });

    renderOtherShipSelect();
    renderAll();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initUI);
    } else {
      initUI();
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
