// Per Regna — Building Resource & Cargo Calculator Tab (integrated into Combat Simulator)
(function (root) {
  'use strict';

  const RESOURCES = [
    { key: 'steel', label: 'Steel', short: 'S', color: '#94a3b8' },
    { key: 'quartz', label: 'Quartz', short: 'Q', color: '#c084fc' },
    { key: 'gas', label: 'Gas', short: 'G', color: '#34d399' },
    { key: 'iridium', label: 'Iridium', short: 'Ir', color: '#38bdf8' },
    { key: 'silicium', label: 'Silicium', short: 'Si', color: '#fb923c' },
    { key: 'elerium', label: 'Elerium', short: 'El', color: '#f43f5e' },
  ];

  const RESOURCE_KEYS = RESOURCES.map((r) => r.key);
  const PRIMARY_HAULERS = ['Cargo Ship', 'Freighter', 'Megahauler'];
  const TRADE_NETWORKS_PCT_PER_LVL = 5;
  const GALACTIC_COMMERCE_PCT_PER_LVL = 8;
  const FUEL_BUFFER_PCT = 1;

  function emptyResourceMap() {
    const map = {};
    for (const key of RESOURCE_KEYS) map[key] = 0;
    return map;
  }

  function getLevelCost(building, fromLevel) {
    const lvl = Math.max(0, Math.floor(Number(fromLevel) || 0));
    const mult = Number(building.cost_multiplier) || 1.5;
    const factor = Math.pow(mult, lvl);
    const costs = emptyResourceMap();
    let total = 0;

    for (const key of RESOURCE_KEYS) {
      const base = Number(building.cost && building.cost[key]) || 0;
      if (base > 0) {
        const val = Math.floor(base * factor);
        costs[key] = val;
        total += val;
      }
    }

    return {
      from: lvl,
      to: lvl + 1,
      costs,
      total,
      overflow: !Number.isFinite(total),
    };
  }

  function calculateBuildingUpgrade(building, currentLevel, targetLevel) {
    const cur = Math.max(0, Math.floor(Number(currentLevel) || 0));
    const tgt = Math.max(0, Math.floor(Number(targetLevel) || 0));
    const totals = emptyResourceMap();
    const levels = [];
    let grandTotal = 0;
    let overflow = false;

    if (!building || tgt <= cur) {
      return {
        building,
        currentLevel: cur,
        targetLevel: tgt,
        levelSpan: 0,
        levels,
        totals,
        grandTotal: 0,
        overflow: false,
      };
    }

    for (let lvl = cur; lvl < tgt; lvl++) {
      const step = getLevelCost(building, lvl);
      if (step.overflow) overflow = true;
      for (const key of RESOURCE_KEYS) totals[key] += step.costs[key];
      grandTotal += step.total;
      levels.push(step);
    }

    if (!Number.isFinite(grandTotal)) overflow = true;

    return {
      building,
      currentLevel: cur,
      targetLevel: tgt,
      levelSpan: tgt - cur,
      levels,
      totals,
      grandTotal,
      overflow,
    };
  }

  function aggregateUpgrades(results) {
    const totals = emptyResourceMap();
    let grandTotal = 0;
    let overflow = false;

    for (const res of results || []) {
      if (!res || !res.totals) continue;
      if (res.overflow) overflow = true;
      for (const key of RESOURCE_KEYS) totals[key] += Number(res.totals[key]) || 0;
      grandTotal += Number(res.grandTotal) || 0;
    }

    if (!Number.isFinite(grandTotal)) overflow = true;
    return { totals, grandTotal, overflow };
  }

  function getCargoMultiplier(techState) {
    const tn = Math.max(0, Math.floor(Number(techState && techState.tradeNetworksLvl) || 0));
    const gc = Math.max(0, Math.floor(Number(techState && techState.galacticCommerceLvl) || 0));
    const extra = Number(techState && techState.extraBonusPct) || 0;
    const bonusPct = tn * TRADE_NETWORKS_PCT_PER_LVL + gc * GALACTIC_COMMERCE_PCT_PER_LVL + extra;
    return {
      tradeNetworksLvl: tn,
      galacticCommerceLvl: gc,
      extraBonusPct: extra,
      bonusPct,
      multiplier: Math.max(0.01, 1 + bonusPct / 100),
    };
  }

  function getEffectiveCargo(baseCargo, techState) {
    const base = Math.max(0, Number(baseCargo) || 0);
    if (base <= 0) return 0;
    const { multiplier } = getCargoMultiplier(techState);
    return Math.max(1, Math.floor(base * multiplier));
  }

  function calculateShipsNeeded(totals, ship, techState) {
    const multInfo = getCargoMultiplier(techState);
    const baseCargo = ship ? Number(ship.cargo) || 0 : 0;
    const effectiveCargo = getEffectiveCargo(baseCargo, techState);
    const bufferMult = 1 + FUEL_BUFFER_PCT / 100;

    let totalResources = 0;
    const perResourceShips = {};
    for (const key of RESOURCE_KEYS) {
      const amt = Math.max(0, Number(totals && totals[key]) || 0);
      totalResources += amt;
      const amtBuffered = amt > 0 ? Math.ceil(amt * bufferMult) : 0;
      perResourceShips[key] = amtBuffered > 0 && effectiveCargo > 0 ? Math.ceil(amtBuffered / effectiveCargo) : 0;
    }

    const bufferedCargo = totalResources > 0 ? Math.ceil(totalResources * bufferMult) : 0;
    const shipsNeeded = bufferedCargo > 0 && effectiveCargo > 0 ? Math.ceil(bufferedCargo / effectiveCargo) : 0;
    const totalCapacity = shipsNeeded * effectiveCargo;
    const spareCapacity = Math.max(0, totalCapacity - bufferedCargo);
    const fillPct = totalCapacity > 0 ? Math.min(100, (bufferedCargo / totalCapacity) * 100) : 0;

    return {
      ship,
      baseCargo,
      effectiveCargo,
      multiplier: multInfo.multiplier,
      bonusPct: multInfo.bonusPct,
      fuelBufferPct: FUEL_BUFFER_PCT,
      totalResources,
      bufferedCargo,
      shipsNeeded,
      totalCapacity,
      spareCapacity,
      fillPct,
      perResourceShips,
    };
  }

  function formatCompact(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '∞';
    const abs = Math.abs(n);
    if (abs >= 1e15) return (n / 1e15).toFixed(2) + 'Q';
    if (abs >= 1e12) return (n / 1e12).toFixed(2) + 'T';
    if (abs >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return (n / 1e3).toFixed(2) + 'K';
    return Math.floor(n).toLocaleString('en-US');
  }

  function formatExact(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return 'Overflow';
    if (Math.abs(n) >= 1e15) return n.toExponential(3);
    return Math.floor(n).toLocaleString('en-US');
  }

  const CALC = {
    RESOURCES,
    RESOURCE_KEYS,
    TRADE_NETWORKS_PCT_PER_LVL,
    GALACTIC_COMMERCE_PCT_PER_LVL,
    FUEL_BUFFER_PCT,
    emptyResourceMap,
    getLevelCost,
    calculateBuildingUpgrade,
    aggregateUpgrades,
    getCargoMultiplier,
    getEffectiveCargo,
    calculateShipsNeeded,
    formatCompact,
    formatExact,
  };

  root.BuildingCargoCalc = CALC;

  // Shared live state between Building Cargo and Ship Cargo tabs so both tabs can add up automatically
  root.PR_CARGO_SHARED = root.PR_CARGO_SHARED || {
    building: { totals: emptyResourceMap(), grandTotal: 0, overflow: false, label: '' },
    ship: { totals: emptyResourceMap(), grandTotal: 0, overflow: false, label: '' },
  };

  function addResourceMaps(a, b) {
    const out = emptyResourceMap();
    for (const key of RESOURCE_KEYS) {
      out[key] = (Number(a && a[key]) || 0) + (Number(b && b[key]) || 0);
    }
    return out;
  }

  // ============================================================================
  // UI Controller for #tab-cargo
  // ============================================================================
  function initUI() {
    const DATA = root.PER_REGNA_DATA;
    const container = document.getElementById('tab-cargo');
    if (!DATA || !DATA.buildings || !container) return;

    const STORAGE_KEY = 'pr_building_cargo_calc_v1';
    const defaultState = {
      realmFilter: 'all',
      buildingName: 'Steel Refinery',
      currentLevel: 0,
      targetLevel: 10,
      selectedShipName: 'Freighter',
      tradeNetworksLvl: 0,
      galacticCommerceLvl: 0,
      extraBonusPct: 0,
      queue: [],
      useQueue: true,
      combineTabs: true,
    };

    let state = loadState();

    function loadState() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
        return {
          ...defaultState,
          ...saved,
          queue: Array.isArray(saved.queue) ? saved.queue : [],
        };
      } catch (_) {
        return { ...defaultState };
      }
    }

    function saveState() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (_) {}
      root.dispatchEvent(new CustomEvent('pr-cargo-prefs-changed', {
        detail: {
          source: 'building-cargo',
          selectedShipName: state.selectedShipName,
          tradeNetworksLvl: state.tradeNetworksLvl,
          galacticCommerceLvl: state.galacticCommerceLvl,
          extraBonusPct: state.extraBonusPct,
          combineTabs: state.combineTabs,
        },
      }));
    }

    const els = {
      realmFilter: document.getElementById('cargo-realm-filter'),
      buildingSelect: document.getElementById('cargo-building-select'),
      buildingMeta: document.getElementById('cargo-building-meta'),
      currentLevel: document.getElementById('cargo-current-level'),
      targetLevel: document.getElementById('cargo-target-level'),
      curDec: document.getElementById('cargo-cur-dec'),
      curInc: document.getElementById('cargo-cur-inc'),
      tgtDec: document.getElementById('cargo-tgt-dec'),
      tgtInc: document.getElementById('cargo-tgt-inc'),
      levelWarning: document.getElementById('cargo-level-warning'),
      btnAddQueue: document.getElementById('cargo-btn-add-queue'),
      queueSection: document.getElementById('cargo-queue-section'),
      queueCount: document.getElementById('cargo-queue-count'),
      useQueueToggle: document.getElementById('cargo-use-queue-toggle'),
      btnClearQueue: document.getElementById('cargo-btn-clear-queue'),
      queueList: document.getElementById('cargo-queue-list'),
      primaryShipsGrid: document.getElementById('cargo-primary-ships-grid'),
      otherShipSelect: document.getElementById('cargo-other-ship-select'),
      selectedShipTag: document.getElementById('cargo-selected-ship-tag'),
      cargoMultBadge: document.getElementById('cargo-mult-badge'),
      techTradeNetworks: document.getElementById('cargo-tech-trade-networks'),
      techGalacticCommerce: document.getElementById('cargo-tech-galactic-commerce'),
      techExtraBonus: document.getElementById('cargo-tech-extra-bonus'),
      resultScopeLabel: document.getElementById('cargo-result-scope-label'),
      heroShipCount: document.getElementById('cargo-hero-ship-count'),
      heroShipName: document.getElementById('cargo-hero-ship-name'),
      combineToggle: document.getElementById('cargo-combine-toggle'),
      btnCopyShips: document.getElementById('cargo-btn-copy-ships'),
      btnCopySummary: document.getElementById('cargo-btn-copy-summary'),
      capacityBarFill: document.getElementById('cargo-capacity-bar-fill'),
      statTotalCargo: document.getElementById('cargo-stat-total-cargo'),
      statPerShip: document.getElementById('cargo-stat-per-ship'),
      statFleetCap: document.getElementById('cargo-stat-fleet-cap'),
      statSpareCap: document.getElementById('cargo-stat-spare-cap'),
      statFillPct: document.getElementById('cargo-stat-fill-pct'),
      haulerCompareGrid: document.getElementById('cargo-hauler-compare-grid'),
      totalResourcesExact: document.getElementById('cargo-total-resources-exact'),
      resourcesGrid: document.getElementById('cargo-resources-grid'),
      breakdownCount: document.getElementById('cargo-breakdown-count'),
      breakdownThead: document.getElementById('cargo-breakdown-thead'),
      breakdownTbody: document.getElementById('cargo-breakdown-tbody'),
      toast: document.getElementById('cargo-toast'),
    };

    const cargoShips = DATA.ships.filter((s) => (s.cargo || 0) > 0);
    const primaryHaulers = PRIMARY_HAULERS.map((name) => cargoShips.find((s) => s.name === name)).filter(Boolean);
    const otherShips = cargoShips
      .filter((s) => !PRIMARY_HAULERS.includes(s.name))
      .sort((a, b) => b.cargo - a.cargo || a.name.localeCompare(b.name));

    function getBuilding(name) {
      return DATA.buildings.find((b) => b.name === name) || DATA.buildings[0];
    }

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

    function renderBuildingSelect() {
      const filtered =
        state.realmFilter === 'all'
          ? DATA.buildings
          : DATA.buildings.filter((b) => String(b.realm) === String(state.realmFilter));

      els.buildingSelect.innerHTML = '';
      const groups = new Map();
      for (const b of filtered) {
        const key = `Realm ${b.realm} — ${b.category}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(b);
      }

      for (const [label, list] of groups.entries()) {
        const optgroup = document.createElement('optgroup');
        optgroup.label = label;
        for (const b of list) {
          const opt = document.createElement('option');
          opt.value = b.name;
          opt.textContent = `${b.name} (×${b.cost_multiplier})`;
          optgroup.appendChild(opt);
        }
        els.buildingSelect.appendChild(optgroup);
      }

      if (!filtered.some((b) => b.name === state.buildingName) && filtered.length > 0) {
        state.buildingName = filtered[0].name;
      }
      els.buildingSelect.value = state.buildingName;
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

    function renderBuildingMeta(building) {
      const baseParts = CALC.RESOURCES
        .filter((r) => (building.cost[r.key] || 0) > 0)
        .map((r) => `${r.short}: ${CALC.formatCompact(building.cost[r.key])}`);

      els.buildingMeta.innerHTML = `
        <span class="cargo-realm-badge r${building.realm}">Realm ${building.realm}</span>
        <span class="cargo-meta-chip">${building.category}</span>
        <span class="cargo-meta-chip">${building.placement}</span>
        <span class="cargo-meta-chip">Cost mult: ×${building.cost_multiplier}</span>
        <span class="cargo-meta-chip">Lvl 1 base: ${baseParts.join(' · ')}</span>
      `;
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
          saveState();
          renderAll();
        });
        els.primaryShipsGrid.appendChild(btn);
      }

      const isOther = otherShips.some((s) => s.name === state.selectedShipName);
      els.otherShipSelect.value = isOther ? state.selectedShipName : '';
    }

    function renderQueue() {
      const hasQueue = state.queue.length > 0;
      els.queueSection.hidden = !hasQueue;
      els.queueCount.textContent = String(state.queue.length);
      els.useQueueToggle.checked = state.useQueue;

      els.queueList.innerHTML = '';
      state.queue.forEach((item, idx) => {
        const b = getBuilding(item.buildingName);
        const res = CALC.calculateBuildingUpgrade(b, item.currentLevel, item.targetLevel);
        const li = document.createElement('li');
        li.className = 'cargo-queue-item';
        li.innerHTML = `
          <div class="cargo-queue-item-main">
            <span class="cargo-realm-badge r${b.realm}">R${b.realm}</span>
            <strong>${b.name}</strong>
            <span class="muted">Lvl ${item.currentLevel} → ${item.targetLevel} (${CALC.formatCompact(res.grandTotal)})</span>
          </div>
          <button type="button" class="cargo-queue-remove" aria-label="Remove from queue" title="Remove">×</button>
        `;
        li.querySelector('.cargo-queue-remove').addEventListener('click', () => {
          state.queue.splice(idx, 1);
          saveState();
          renderAll();
        });
        els.queueList.appendChild(li);
      });
    }

    function renderBreakdownTable(activeQueueMode, singleResult, ownTotals, ownGrandTotal, combinedTotals, combinedGrandTotal, shipExtra) {
      const activeResources = CALC.RESOURCES.filter((r) => (combinedTotals[r.key] || 0) > 0);
      const cols = activeResources.length > 0 ? activeResources : CALC.RESOURCES.slice(0, 3);

      const headerCells = [
        `<th>${activeQueueMode ? 'Building Upgrade' : 'Level Step'}</th>`,
        ...cols.map((r) => `<th style="color:${r.color}">${r.label}</th>`),
        `<th>Total</th>`,
      ];
      els.breakdownThead.innerHTML = `<tr>${headerCells.join('')}</tr>`;
      els.breakdownTbody.innerHTML = '';

      if (activeQueueMode) {
        els.breakdownCount.textContent = `${state.queue.length} queued`;
        for (const item of state.queue) {
          const b = getBuilding(item.buildingName);
          const res = CALC.calculateBuildingUpgrade(b, item.currentLevel, item.targetLevel);
          const tr = document.createElement('tr');
          tr.innerHTML = [
            `<td>${b.name} (${item.currentLevel} → ${item.targetLevel})</td>`,
            ...cols.map((r) => `<td>${CALC.formatExact(res.totals[r.key] || 0)}</td>`),
            `<td>${CALC.formatExact(res.grandTotal)}</td>`,
          ].join('');
          els.breakdownTbody.appendChild(tr);
        }
      } else {
        els.breakdownCount.textContent = `${singleResult.levels.length} step${singleResult.levels.length === 1 ? '' : 's'}`;
        for (const step of singleResult.levels) {
          const tr = document.createElement('tr');
          tr.innerHTML = [
            `<td>Lvl ${step.from} → ${step.to}</td>`,
            ...cols.map((r) => `<td>${CALC.formatExact(step.costs[r.key] || 0)}</td>`),
            `<td>${CALC.formatExact(step.total)}</td>`,
          ].join('');
          els.breakdownTbody.appendChild(tr);
        }
      }

      if (shipExtra && shipExtra.grandTotal > 0) {
        const shipTr = document.createElement('tr');
        shipTr.innerHTML = [
          `<td style="color:var(--accent)">+ Ship Cargo (${shipExtra.label || 'Ships'})</td>`,
          ...cols.map((r) => `<td>${CALC.formatExact(shipExtra.totals[r.key] || 0)}</td>`),
          `<td>${CALC.formatExact(shipExtra.grandTotal)}</td>`,
        ].join('');
        els.breakdownTbody.appendChild(shipTr);
      }

      if ((activeQueueMode && state.queue.length > 0) || singleResult.levels.length > 0 || (shipExtra && shipExtra.grandTotal > 0)) {
        const totalTr = document.createElement('tr');
        totalTr.className = 'total-row';
        totalTr.innerHTML = [
          `<td>${shipExtra && shipExtra.grandTotal > 0 ? 'Combined Total' : 'Total'}</td>`,
          ...cols.map((r) => `<td>${CALC.formatExact(combinedTotals[r.key] || 0)}</td>`),
          `<td>${CALC.formatExact(combinedGrandTotal)}</td>`,
        ].join('');
        els.breakdownTbody.appendChild(totalTr);
      } else {
        const emptyTr = document.createElement('tr');
        emptyTr.innerHTML = `<td colspan="${cols.length + 2}" style="text-align:center;color:var(--text-muted);padding:16px;">Select a target level higher than current level to see breakdown.</td>`;
        els.breakdownTbody.appendChild(emptyTr);
      }
    }

    function renderResults(skipBroadcast) {
      const building = getBuilding(state.buildingName);
      const ship = getShip(state.selectedShipName);
      const tech = getTechState();
      const multInfo = CALC.getCargoMultiplier(tech);

      els.selectedShipTag.textContent = ship.name;
      els.cargoMultBadge.textContent = `×${multInfo.multiplier.toFixed(2)} (+${multInfo.bonusPct}%)`;
      if (els.combineToggle) els.combineToggle.checked = state.combineTabs !== false;

      const activeQueueMode = state.queue.length > 0 && state.useQueue;
      const singleResult = CALC.calculateBuildingUpgrade(building, state.currentLevel, state.targetLevel);
      let ownTotals;
      let ownGrandTotal;
      let overflow = false;
      let ownScopeLabel;

      if (state.targetLevel <= state.currentLevel) {
        els.levelWarning.hidden = false;
        els.levelWarning.textContent = 'Target level must be higher than current level.';
      } else if (singleResult.overflow) {
        els.levelWarning.hidden = false;
        els.levelWarning.textContent = 'Target level is too high and exceeds standard numeric precision.';
      } else {
        els.levelWarning.hidden = true;
      }

      if (activeQueueMode) {
        const queueResults = state.queue.map((q) =>
          CALC.calculateBuildingUpgrade(getBuilding(q.buildingName), q.currentLevel, q.targetLevel)
        );
        const agg = CALC.aggregateUpgrades(queueResults);
        ownTotals = agg.totals;
        ownGrandTotal = agg.grandTotal;
        overflow = agg.overflow;
        ownScopeLabel = `Shipment Queue · ${state.queue.length} building upgrade${state.queue.length === 1 ? '' : 's'}`;
      } else {
        ownTotals = singleResult.totals;
        ownGrandTotal = singleResult.grandTotal;
        overflow = singleResult.overflow;
        ownScopeLabel = `${building.name} · Level ${state.currentLevel} → ${state.targetLevel} (${singleResult.levelSpan} level${singleResult.levelSpan === 1 ? '' : 's'})`;
      }

      // Publish live Building Cargo totals for the Ship Cargo tab
      root.PR_CARGO_SHARED.building = {
        totals: ownTotals,
        grandTotal: ownGrandTotal,
        overflow,
        label: ownScopeLabel,
      };
      if (!skipBroadcast) {
        root.dispatchEvent(new CustomEvent('pr-cargo-totals-changed', { detail: { source: 'building-cargo' } }));
      }

      const shipShared = root.PR_CARGO_SHARED.ship;
      const includeShips = state.combineTabs !== false && shipShared && shipShared.grandTotal > 0;
      const totals = includeShips ? addResourceMaps(ownTotals, shipShared.totals) : ownTotals;
      const grandTotal = includeShips ? ownGrandTotal + shipShared.grandTotal : ownGrandTotal;
      if (includeShips && shipShared.overflow) overflow = true;
      const scopeLabel = includeShips
        ? `Combined: ${ownScopeLabel} + Ship Cargo (${shipShared.label || 'Ships'})`
        : ownScopeLabel;

      const shipCalc = CALC.calculateShipsNeeded(totals, ship, tech);

      els.resultScopeLabel.textContent = scopeLabel;
      els.heroShipCount.textContent = overflow ? '∞' : CALC.formatExact(shipCalc.shipsNeeded);
      els.heroShipName.textContent = pluralizeShip(ship.name, shipCalc.shipsNeeded);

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
          saveState();
          renderAll();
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
          <div class="cargo-res-ships">${isZero ? '—' : `${CALC.formatExact(resShips)} ${pluralizeShip(ship.name, resShips)} alone`}</div>
        `;
        if (!isZero) {
          card.addEventListener('click', () => {
            copyText(String(Math.floor(amount)), `${r.label} (${CALC.formatExact(amount)})`);
          });
        }
        els.resourcesGrid.appendChild(card);
      }

      renderBreakdownTable(
        activeQueueMode,
        singleResult,
        ownTotals,
        ownGrandTotal,
        totals,
        grandTotal,
        includeShips ? shipShared : null
      );

      els.btnCopyShips.onclick = () => {
        copyText(String(shipCalc.shipsNeeded), `${CALC.formatExact(shipCalc.shipsNeeded)} ${pluralizeShip(ship.name, shipCalc.shipsNeeded)}`);
      };

      els.btnCopySummary.onclick = () => {
        const lines = [
          `Per Regna — ${scopeLabel}`,
          `--- Resources ---`,
          ...CALC.RESOURCES
            .filter((r) => (totals[r.key] || 0) > 0)
            .map((r) => `${r.label}: ${CALC.formatExact(totals[r.key])} (${CALC.formatCompact(totals[r.key])})`),
          `Total Cargo: ${CALC.formatExact(grandTotal)} (+1% fuel buffer → ${CALC.formatExact(shipCalc.bufferedCargo)})`,
          `--- Cargo Fleet (TN ${tech.tradeNetworksLvl}, GC ${tech.galacticCommerceLvl}${tech.extraBonusPct ? `, Extra +${tech.extraBonusPct}%` : ''}) ---`,
          `${ship.name}: ${CALC.formatExact(shipCalc.shipsNeeded)} (${CALC.formatExact(shipCalc.effectiveCargo)}/ship, ${shipCalc.fillPct.toFixed(1)}% full)`,
        ];
        copyText(lines.join('\n'), 'full upgrade summary');
      };
    }

    function renderAll() {
      els.currentLevel.value = state.currentLevel;
      els.targetLevel.value = state.targetLevel;
      els.techTradeNetworks.value = state.tradeNetworksLvl;
      els.techGalacticCommerce.value = state.galacticCommerceLvl;
      els.techExtraBonus.value = state.extraBonusPct;

      for (const pill of els.realmFilter.querySelectorAll('.pill')) {
        pill.classList.toggle('active', pill.dataset.realm === String(state.realmFilter));
      }

      renderBuildingSelect();
      renderBuildingMeta(getBuilding(state.buildingName));
      renderQueue();
      renderShipCards();
      renderResults();
    }

    function updateLevels(newCur, newTgt) {
      state.currentLevel = Math.max(0, Math.min(200, Math.floor(Number(newCur) || 0)));
      state.targetLevel = Math.max(0, Math.min(200, Math.floor(Number(newTgt) || 0)));
      saveState();
      renderAll();
    }

    els.realmFilter.addEventListener('click', (e) => {
      const btn = e.target.closest('.pill');
      if (!btn) return;
      state.realmFilter = btn.dataset.realm;
      saveState();
      renderAll();
    });

    els.buildingSelect.addEventListener('change', () => {
      state.buildingName = els.buildingSelect.value;
      saveState();
      renderAll();
    });

    els.currentLevel.addEventListener('input', () => {
      const cur = Math.max(0, Math.min(200, Math.floor(Number(els.currentLevel.value) || 0)));
      state.currentLevel = cur;
      if (state.targetLevel <= cur) state.targetLevel = cur + 1;
      saveState();
      renderResults();
      els.targetLevel.value = state.targetLevel;
    });

    els.targetLevel.addEventListener('input', () => {
      state.targetLevel = Math.max(0, Math.min(200, Math.floor(Number(els.targetLevel.value) || 0)));
      saveState();
      renderResults();
    });

    els.curDec.addEventListener('click', () => updateLevels(state.currentLevel - 1, state.targetLevel));
    els.curInc.addEventListener('click', () => {
      const nextCur = state.currentLevel + 1;
      updateLevels(nextCur, Math.max(state.targetLevel, nextCur + 1));
    });
    els.tgtDec.addEventListener('click', () => updateLevels(state.currentLevel, Math.max(state.currentLevel + 1, state.targetLevel - 1)));
    els.tgtInc.addEventListener('click', () => updateLevels(state.currentLevel, state.targetLevel + 1));

    container.querySelectorAll('[data-cargo-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.cargoDelta) || 1;
        updateLevels(state.currentLevel, state.currentLevel + delta);
      });
    });

    els.btnAddQueue.addEventListener('click', () => {
      if (state.targetLevel <= state.currentLevel) {
        showToast('Set target level higher than current level first');
        return;
      }
      state.queue.push({
        buildingName: state.buildingName,
        currentLevel: state.currentLevel,
        targetLevel: state.targetLevel,
      });
      state.useQueue = true;
      saveState();
      renderAll();
      showToast(`Added ${state.buildingName} (${state.currentLevel} → ${state.targetLevel}) to queue`);
    });

    els.useQueueToggle.addEventListener('change', () => {
      state.useQueue = els.useQueueToggle.checked;
      saveState();
      renderResults();
    });

    els.btnClearQueue.addEventListener('click', () => {
      state.queue = [];
      saveState();
      renderAll();
      showToast('Cleared shipment queue');
    });

    els.otherShipSelect.addEventListener('change', () => {
      if (els.otherShipSelect.value) {
        state.selectedShipName = els.otherShipSelect.value;
        saveState();
        renderAll();
      }
    });

    function bindTechInput(inputEl, key) {
      inputEl.addEventListener('input', () => {
        state[key] = Math.max(0, Number(inputEl.value) || 0);
        saveState();
        renderShipCards();
        renderResults();
      });
    }

    bindTechInput(els.techTradeNetworks, 'tradeNetworksLvl');
    bindTechInput(els.techGalacticCommerce, 'galacticCommerceLvl');
    bindTechInput(els.techExtraBonus, 'extraBonusPct');

    container.querySelectorAll('[data-cargo-tech-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.cargoTechStep;
        const dir = Number(btn.dataset.dir) || 0;
        state[key] = Math.max(0, (Number(state[key]) || 0) + dir);
        saveState();
        renderAll();
      });
    });

    if (els.combineToggle) {
      els.combineToggle.addEventListener('change', () => {
        state.combineTabs = els.combineToggle.checked;
        saveState();
        renderResults(true);
      });
    }

    root.addEventListener('pr-cargo-prefs-changed', (e) => {
      const detail = e.detail || {};
      if (detail.source === 'building-cargo') return;
      if (detail.selectedShipName !== undefined) state.selectedShipName = detail.selectedShipName;
      if (detail.tradeNetworksLvl !== undefined) state.tradeNetworksLvl = detail.tradeNetworksLvl;
      if (detail.galacticCommerceLvl !== undefined) state.galacticCommerceLvl = detail.galacticCommerceLvl;
      if (detail.extraBonusPct !== undefined) state.extraBonusPct = detail.extraBonusPct;
      if (detail.combineTabs !== undefined) state.combineTabs = detail.combineTabs;
      renderAll();
    });

    root.addEventListener('pr-cargo-totals-changed', (e) => {
      const detail = e.detail || {};
      if (detail.source === 'building-cargo') return;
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
