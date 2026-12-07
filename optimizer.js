// Per Regna Minimum Fleet Optimizer
// Finds the minimum fleet (single-ship & optimal mixed compositions) from the user's
// unlocked/selected ships that beats the scouted target at 100% win rate (or 0 losses).

(function (root) {
  "use strict";

  const MAX_SEARCH_COUNT = 10000000000; // 10B for endgame / R4 mega-reports

  function getDeps(data, engine) {
    const d = data || (typeof globalThis !== "undefined" && globalThis.PER_REGNA_DATA);
    const eng = engine || (typeof globalThis !== "undefined" && globalThis.PerRegnaCombat);
    if (!d || !eng) throw new Error("PER_REGNA_DATA and PerRegnaCombat must be loaded.");
    const { shipMap, defenseMap } = eng.getCatalog(d);
    return { data: d, engine: eng, shipMap, defenseMap };
  }

  function metricValue(costInfo, metric, evaluation) {
    if (metric === "raw_cost") return costInfo.rawTotal;
    if (metric === "ship_count") return costInfo.shipCount;
    if (metric === "min_losses" && evaluation) {
      // Minimize expected battle losses first, tie-break by fleet cost
      return evaluation.avgLossWeighted * 1e6 + costInfo.weightedTotal;
    }
    return costInfo.weightedTotal;
  }

  function hasAnyUnits(defenderSpec) {
    let n = 0;
    if (defenderSpec.ships) {
      for (const k in defenderSpec.ships) n += Math.max(0, Number(defenderSpec.ships[k]) || 0);
    }
    if (defenderSpec.defenses) {
      for (const k in defenderSpec.defenses) n += Math.max(0, Number(defenderSpec.defenses[k]) || 0);
    }
    return n > 0;
  }

  function mergeFleets(base, add) {
    const out = {};
    if (base) {
      for (const k in base) {
        const v = Math.floor(Number(base[k]) || 0);
        if (v > 0) out[k] = v;
      }
    }
    if (add) {
      for (const k in add) {
        const v = Math.floor(Number(add[k]) || 0);
        if (v > 0) out[k] = (out[k] || 0) + v;
      }
    }
    return out;
  }

  function cleanFleetObj(obj) {
    const out = {};
    if (!obj) return out;
    for (const k in obj) {
      const v = Math.floor(Number(obj[k]) || 0);
      if (v > 0) out[k] = v;
    }
    return out;
  }

  function findMinSingleShip(shipName, defenderSpec, attackerTech, opts, deps, baseFleet) {
    const { data, engine, shipMap } = deps;
    const ship = shipMap[shipName];
    if (!ship || ship.attack <= 0) return null;

    const evalAt = (n, trials) =>
      engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, { [shipName]: n }), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials, fastCheck: true, data }
      );

    // Fast deterministic worst-case check (trials: 0) during bracketing & binary search
    // — 10x+ faster than running MC on every step, then strictly verified with MC at the end.
    let hi = 1;
    let resHi = evalAt(hi, 0);
    if (!resHi.passed) {
      let lo = 1;
      while (!resHi.passed && hi < MAX_SEARCH_COUNT) {
        lo = hi;
        hi = Math.min(MAX_SEARCH_COUNT, hi * 4);
        resHi = evalAt(hi, 0);
      }
      if (!resHi.passed) return null; // Even MAX_SEARCH_COUNT cannot beat it

      // Binary search [lo + 1, hi]
      let left = lo + 1;
      let right = hi;
      while (left < right) {
        const mid = Math.floor((left + right) / 2);
        if (evalAt(mid, 0).passed) {
          right = mid;
        } else {
          left = mid + 1;
        }
      }
      hi = right;
    }

    // Strict verification with Monte Carlo trials
    let finalEval = evalAt(hi, opts.verifyTrials);
    let prevFailed = hi;
    let bump = Math.max(1, Math.ceil(hi * 0.02));
    let guard = 0;
    while (!finalEval.passed && hi < MAX_SEARCH_COUNT && guard < 20) {
      prevFailed = hi;
      hi = Math.min(MAX_SEARCH_COUNT, hi + bump);
      bump = Math.ceil(bump * 1.5);
      finalEval = evalAt(hi, opts.verifyTrials);
      guard++;
    }
    if (!finalEval.passed) return null;

    // If we bumped, binary-search (NEVER linear hi--) between prevFailed and hi
    if (guard > 0 && hi - prevFailed > 1) {
      let left = prevFailed + 1;
      let right = hi;
      let bestEval = finalEval;
      let steps = 0;
      while (left < right && steps < 14) {
        const mid = Math.floor((left + right) / 2);
        const ev = evalAt(mid, opts.verifyTrials);
        if (ev.passed) {
          right = mid;
          bestEval = ev;
        } else {
          left = mid + 1;
        }
        steps++;
      }
      hi = right;
      finalEval = bestEval;
    }

    const additional = { [shipName]: hi };
    const fleet = mergeFleets(baseFleet, additional);
    const costInfo = engine.computeFleetCost(fleet, shipMap, data.resource_weights);
    const additionalCostInfo = engine.computeFleetCost(additional, shipMap, data.resource_weights);
    return {
      label: shipName,
      kind: "single",
      fleet,
      ownedUsed: cleanFleetObj(baseFleet),
      additional,
      costInfo,
      additionalCostInfo,
      metricScore: metricValue(additionalCostInfo, opts.metric, finalEval),
      evaluation: finalEval,
    };
  }

  // Score how well a ship counters the scouted defender (RF synergy + attack/cost)
  function scoreCounterSynergy(ship, defenderSpec, shipMap, defenseMap, weights) {
    let totalEnemyHp = 0;
    let rfWeightedHp = 0;

    if (defenderSpec.ships) {
      for (const name in defenderSpec.ships) {
        const cnt = defenderSpec.ships[name];
        if (cnt <= 0) continue;
        const e = shipMap[name];
        if (!e) continue;
        const hp = cnt * e.defense;
        totalEnemyHp += hp;
        const rf = Math.min(40, (ship.rapid_fire && ship.rapid_fire[name]) || 1);
        rfWeightedHp += hp * rf;
      }
    }
    if (defenderSpec.defenses) {
      for (const name in defenderSpec.defenses) {
        const cnt = defenderSpec.defenses[name];
        if (cnt <= 0) continue;
        const e = defenseMap[name];
        if (!e) continue;
        const hp = cnt * e.hp;
        totalEnemyHp += hp;
        const rf = Math.min(40, (ship.rapid_fire && ship.rapid_fire[name]) || 1);
        rfWeightedHp += hp * rf;
      }
    }

    const avgRf = totalEnemyHp > 0 ? rfWeightedHp / totalEnemyHp : 1;
    let unitCost = 0;
    for (const r in ship.cost) unitCost += ship.cost[r] * (weights[r] || 1);
    return (ship.attack * avgRf) / Math.max(1, unitCost);
  }

  // Trim each ship count in a passing fleet (or additional fleet on top of baseFleet) via binary search,
  // most expensive first. When keepMixed is true, preserves at least 2 distinct ship types in `current`.
  // When maxCaps is provided (e.g. trimming an owned fleet), never exceeds maxCaps[name].
  function trimMixedFleet(additionalFleet, defenderSpec, attackerTech, opts, deps, keepMixed, baseFleet, maxCaps) {
    const { data, engine, shipMap } = deps;
    const current = cleanFleetObj(additionalFleet);

    const unitMetricCost = (name) => {
      const c = engine.computeFleetCost({ [name]: 1 }, shipMap, data.resource_weights);
      return metricValue(c, opts.metric === "min_losses" ? "weighted_cost" : opts.metric);
    };

    const countActiveTypes = () => Object.keys(current).filter((k) => current[k] > 0).length;

    // Two passes of coordinate descent (most expensive ship trimmed first)
    for (let pass = 0; pass < 2; pass++) {
      const names = Object.keys(current)
        .filter((k) => current[k] > 0)
        .sort((a, b) => unitMetricCost(b) - unitMetricCost(a));

      for (const name of names) {
        const curVal = current[name];
        if (curVal <= 0) continue;

        const canDropToZero = !keepMixed || countActiveTypes() > 2;
        if (canDropToZero) {
          const testZero = Object.assign({}, current, { [name]: 0 });
          if (
            engine.evaluateFleet(
              { ships: mergeFleets(baseFleet, testZero), tech: attackerTech },
              defenderSpec,
              { goal: opts.goal, trials: 0, fastCheck: true, data }
            ).passed
          ) {
            delete current[name];
            continue;
          }
        }

        // Preserve at least a meaningful presence (15% of initial or >= 1) when keepMixed protects a 2-ship comp
        const minFloor = !canDropToZero ? Math.max(1, Math.floor(curVal * 0.15)) : 1;

        // Binary search [minFloor, curVal] using fast worst-case check (capped at 22 steps)
        let left = minFloor;
        let right = curVal;
        let bsSteps = 0;
        while (left < right && bsSteps < 22) {
          const mid = Math.floor((left + right) / 2);
          const candidate = Object.assign({}, current, { [name]: mid });
          if (
            engine.evaluateFleet(
              { ships: mergeFleets(baseFleet, candidate), tech: attackerTech },
              defenderSpec,
              { goal: opts.goal, trials: 0, fastCheck: true, data }
            ).passed
          ) {
            right = mid;
          } else {
            left = mid + 1;
          }
          bsSteps++;
        }
        current[name] = right;
      }
    }

    // Strict verification
    let evalRes = engine.evaluateFleet(
      { ships: mergeFleets(baseFleet, current), tech: attackerTech },
      defenderSpec,
      { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
    );

    // If strict MC failed on an edge roll, bump the cheapest combat ship with headroom slightly
    if (!evalRes.passed) {
      const names = Object.keys(maxCaps || current).sort((a, b) => unitMetricCost(a) - unitMetricCost(b));
      let guard = 0;
      while (!evalRes.passed && guard < 20) {
        let bumped = false;
        for (const n of names) {
          const cur = current[n] || 0;
          const cap = maxCaps ? maxCaps[n] || 0 : MAX_SEARCH_COUNT;
          if (cur < cap) {
            const step = Math.max(1, Math.ceil(Math.max(cur, 10) * 0.02));
            current[n] = Math.min(cap, cur + step);
            bumped = true;
            break;
          }
        }
        if (!bumped) break;
        evalRes = engine.evaluateFleet(
          { ships: mergeFleets(baseFleet, current), tech: attackerTech },
          defenderSpec,
          { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
        );
        guard++;
      }
      if (!evalRes.passed) return null;
    }

    // Remove zero keys
    for (const k in current) {
      if (current[k] <= 0) delete current[k];
    }

    const totalFleet = mergeFleets(baseFleet, current);
    const costInfo = engine.computeFleetCost(totalFleet, shipMap, data.resource_weights);
    const additionalCostInfo = engine.computeFleetCost(current, shipMap, data.resource_weights);
    const activeNames = Object.keys(current);
    return {
      label: activeNames.join(" + "),
      kind: activeNames.length > 1 ? "mixed" : "single",
      fleet: totalFleet,
      ownedUsed: cleanFleetObj(baseFleet),
      additional: current,
      costInfo,
      additionalCostInfo,
      metricScore: metricValue(additionalCostInfo, opts.metric, evalRes),
      evaluation: evalRes,
    };
  }

  function optimizeMixedTemplate(weightsMap, defenderSpec, attackerTech, opts, deps, baseFleet) {
    const { data, engine, shipMap } = deps;
    const names = Object.keys(weightsMap);
    if (names.length < 2) return null;

    // Normalize weights to integer counts per unit scale based on relative unit cost
    const unitCosts = {};
    let maxUnitCost = 1;
    for (const n of names) {
      const c = engine.computeFleetCost({ [n]: 1 }, shipMap, data.resource_weights);
      unitCosts[n] = Math.max(1, c.weightedTotal);
      if (unitCosts[n] > maxUnitCost) maxUnitCost = unitCosts[n];
    }

    const buildScaled = (scale) => {
      const fl = {};
      for (const n of names) {
        const count = Math.max(1, Math.round((scale * weightsMap[n] * maxUnitCost) / unitCosts[n]));
        fl[n] = count;
      }
      return fl;
    };

    let hi = 1;
    let res = engine.evaluateFleet(
      { ships: mergeFleets(baseFleet, buildScaled(hi)), tech: attackerTech },
      defenderSpec,
      { goal: opts.goal, trials: 0, fastCheck: true, data }
    );
    let lo = 0;
    while (!res.passed && hi < MAX_SEARCH_COUNT) {
      lo = hi;
      hi = Math.min(MAX_SEARCH_COUNT, hi * 4);
      res = engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, buildScaled(hi)), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: 0, fastCheck: true, data }
      );
    }
    if (!res.passed) return null;

    // Binary search scale
    let left = Math.max(0.1, lo);
    let right = hi;
    for (let iter = 0; iter < 16; iter++) {
      const mid = (left + right) / 2;
      const check = engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, buildScaled(mid)), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: 0, fastCheck: true, data }
      );
      if (check.passed) right = mid;
      else left = mid;
    }

    const initialFleet = buildScaled(right);
    return trimMixedFleet(initialFleet, defenderSpec, attackerTech, opts, deps, true, baseFleet);
  }

  // Finds the minimum fleet that uses EVERY ship type in `shipNames` (at least 1 of each).
  // - If `ownedCaps` is provided (when owned ships alone already win), scales down the player's
  //   exact owned ratio across all selected ships via binary search (never exceeding ownedCaps).
  // - Otherwise, builds an equal-cost-weighted mix of ALL selected ships (on top of optional baseFleet)
  //   and binary-searches the minimum scale + gentle trim keeping every ship >= 1.
  function findAllSelectedMix(shipNames, defenderSpec, attackerTech, opts, deps, baseFleet, ownedCaps) {
    const { data, engine, shipMap } = deps;
    const names = (shipNames || []).filter((n) => shipMap[n] && shipMap[n].attack > 0);
    if (names.length < 2) return null;

    if (ownedCaps) {
      // Scale owned fleet proportionally by p in (0, 1], keeping at least 1 of every selected ship
      const buildRatio = (p) => {
        const fl = {};
        for (const n of names) {
          const cap = ownedCaps[n] || 0;
          if (cap > 0) fl[n] = Math.min(cap, Math.max(1, Math.ceil(cap * p)));
        }
        return fl;
      };

      let left = 0.0001;
      let right = 1.0;
      for (let iter = 0; iter < 18; iter++) {
        const mid = (left + right) / 2;
        const ok = engine.evaluateFleet(
          { ships: buildRatio(mid), tech: attackerTech },
          defenderSpec,
          { goal: opts.goal, trials: 0, fastCheck: true, data }
        ).passed;
        if (ok) right = mid;
        else left = mid;
      }

      let fleet = buildRatio(right);
      let evalRes = engine.evaluateFleet(
        { ships: fleet, tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
      );

      // If strict MC failed on an edge roll, step p up slightly until it passes (capped at 1.0)
      let pStep = right;
      let guard = 0;
      while (!evalRes.passed && pStep < 1.0 && guard < 15) {
        pStep = Math.min(1.0, pStep + 0.02);
        fleet = buildRatio(pStep);
        evalRes = engine.evaluateFleet(
          { ships: fleet, tech: attackerTech },
          defenderSpec,
          { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
        );
        guard++;
      }
      if (!evalRes.passed) {
        fleet = buildRatio(1.0);
        evalRes = engine.evaluateFleet(
          { ships: fleet, tech: attackerTech },
          defenderSpec,
          { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
        );
      }

      const costInfo = engine.computeFleetCost(fleet, shipMap, data.resource_weights);
      const zeroCost = engine.computeFleetCost({}, shipMap, data.resource_weights);
      return {
        label: names.join(" + "),
        kind: "mixed",
        allSelected: true,
        fleet,
        ownedUsed: fleet,
        additional: {},
        costInfo,
        additionalCostInfo: zeroCost,
        metricScore: 0,
        evaluation: evalRes,
      };
    }

    // Build an equal-cost-weighted mix containing EVERY selected ship type
    const weightsMap = {};
    const w = 1 / names.length;
    for (const n of names) weightsMap[n] = w;

    const unitCosts = {};
    let maxUnitCost = 1;
    for (const n of names) {
      const c = engine.computeFleetCost({ [n]: 1 }, shipMap, data.resource_weights);
      unitCosts[n] = Math.max(1, c.weightedTotal);
      if (unitCosts[n] > maxUnitCost) maxUnitCost = unitCosts[n];
    }

    const buildScaled = (scale) => {
      const fl = {};
      for (const n of names) {
        fl[n] = Math.max(1, Math.round((scale * weightsMap[n] * maxUnitCost) / unitCosts[n]));
      }
      return fl;
    };

    let hi = 1;
    let res = engine.evaluateFleet(
      { ships: mergeFleets(baseFleet, buildScaled(hi)), tech: attackerTech },
      defenderSpec,
      { goal: opts.goal, trials: 0, fastCheck: true, data }
    );
    let lo = 0;
    while (!res.passed && hi < MAX_SEARCH_COUNT) {
      lo = hi;
      hi = Math.min(MAX_SEARCH_COUNT, hi * 4);
      res = engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, buildScaled(hi)), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: 0, fastCheck: true, data }
      );
    }
    if (!res.passed) return null;

    let left = Math.max(0.05, lo);
    let right = hi;
    for (let iter = 0; iter < 18; iter++) {
      const mid = (left + right) / 2;
      const check = engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, buildScaled(mid)), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: 0, fastCheck: true, data }
      );
      if (check.passed) right = mid;
      else left = mid;
    }

    // Verify strictly and keep EVERY selected ship type present (>= 1)
    let addFleet = buildScaled(right);
    let evalRes = engine.evaluateFleet(
      { ships: mergeFleets(baseFleet, addFleet), tech: attackerTech },
      defenderSpec,
      { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
    );
    let scaleUp = right;
    let guard = 0;
    while (!evalRes.passed && guard < 15) {
      scaleUp *= 1.03;
      addFleet = buildScaled(scaleUp);
      evalRes = engine.evaluateFleet(
        { ships: mergeFleets(baseFleet, addFleet), tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: opts.verifyTrials, fastCheck: true, data }
      );
      guard++;
    }
    if (!evalRes.passed) return null;

    const totalFleet = mergeFleets(baseFleet, addFleet);
    const costInfo = engine.computeFleetCost(totalFleet, shipMap, data.resource_weights);
    const additionalCostInfo = engine.computeFleetCost(addFleet, shipMap, data.resource_weights);
    return {
      label: names.join(" + "),
      kind: "mixed",
      allSelected: true,
      fleet: totalFleet,
      ownedUsed: cleanFleetObj(baseFleet),
      additional: addFleet,
      costInfo,
      additionalCostInfo,
      metricScore: metricValue(additionalCostInfo, opts.metric, evalRes),
      evaluation: evalRes,
    };
  }

  /**
   * Main entry point: finds all viable single-ship minimums + optimal mixed fleets,
   * and returns the overall best minimum fleet for the user's constraints.
   * Supports optional `options.ownedShips` — ships the player already owns:
   * - If ownedShips alone already satisfies the victory goal, trims ownedShips to the
   *   minimum subset to send (0 ships to build!).
   * - Otherwise, keeps ownedShips as the base fleet and finds the minimum ADDITIONAL
   *   ships to build from allowedShipNames.
   */
  function findMinimumFleet(defenderSpec, allowedShipNames, attackerTech, options) {
    const opts = Object.assign(
      {
        goal: "win100", // 'win100' | 'flawless'
        metric: "weighted_cost", // 'weighted_cost' | 'min_losses' | 'raw_cost' | 'ship_count'
        verifyTrials: 40,
        includeMixed: true,
        ownedShips: null,
      },
      options || {}
    );

    const deps = getDeps(opts.data, opts.engine);
    const { data, engine, shipMap, defenseMap } = deps;

    if (!hasAnyUnits(defenderSpec)) {
      return {
        ok: false,
        error: "Enter at least one enemy ship or defense from the scout report.",
      };
    }

    const ownedBase = cleanFleetObj(opts.ownedShips);
    const hasOwned = Object.keys(ownedBase).length > 0;
    let ownedStatus = "none"; // 'none' | 'sufficient' | 'needs_more'
    let ownedAloneEval = null;

    // Step 0: If the player entered their own ships, check if their current fleet already beats the target!
    if (hasOwned) {
      ownedAloneEval = engine.evaluateFleet(
        { ships: ownedBase, tech: attackerTech },
        defenderSpec,
        { goal: opts.goal, trials: opts.verifyTrials, fastCheck: false, data }
      );

      if (ownedAloneEval.passed) {
        ownedStatus = "sufficient";
        // 1) Proportional mix using ALL owned/selected ship types (minimum of each)
        const ownedNames = Object.keys(ownedBase);
        const allSelectedOwned =
          ownedNames.length >= 2
            ? findAllSelectedMix(ownedNames, defenderSpec, attackerTech, opts, deps, null, ownedBase)
            : null;

        // 2) Cheapest trimmed subset of owned ships (may drop some ship types)
        const trimmed = trimMixedFleet(ownedBase, defenderSpec, attackerTech, opts, deps, false, null, ownedBase);
        const subsetFleet = trimmed ? trimmed.fleet : ownedBase;
        const subsetEval = trimmed ? trimmed.evaluation : ownedAloneEval;
        const subsetCost = engine.computeFleetCost(subsetFleet, shipMap, data.resource_weights);
        const zeroCost = engine.computeFleetCost({}, shipMap, data.resource_weights);
        const activeNames = Object.keys(subsetFleet);

        const bestOwnedSol = {
          label: activeNames.join(" + "),
          kind: activeNames.length > 1 ? "mixed" : "single",
          fleet: subsetFleet,
          ownedUsed: subsetFleet,
          additional: {},
          costInfo: subsetCost,
          additionalCostInfo: zeroCost,
          metricScore: 0,
          evaluation: subsetEval,
        };

        const primarySol = allSelectedOwned || bestOwnedSol;
        const bestWorstLog = engine.simulateBattle(
          { ships: primarySol.fleet, tech: attackerTech },
          defenderSpec,
          { mode: "worstCase", data, recordLog: true }
        );
        const bestAvgLog = engine.simulateBattle(
          { ships: primarySol.fleet, tech: attackerTech },
          defenderSpec,
          { mode: "average", data, recordLog: true }
        );
        const altSubsetLog =
          allSelectedOwned && bestOwnedSol !== primarySol
            ? engine.simulateBattle(
                { ships: bestOwnedSol.fleet, tech: attackerTech },
                defenderSpec,
                { mode: "worstCase", data, recordLog: true }
              )
            : null;

        return {
          ok: true,
          goal: opts.goal,
          metric: opts.metric,
          ownedStatus,
          ownedBase,
          ownedAloneEval,
          best: primarySol,
          bestWorstLog,
          bestAvgLog,
          allSelectedMix: allSelectedOwned,
          allSelectedMixWorstLog: allSelectedOwned ? bestWorstLog : null,
          bestMixed: altSubsetLog ? bestOwnedSol : primarySol.kind === "mixed" ? primarySol : null,
          bestMixedWorstLog: altSubsetLog || (primarySol.kind === "mixed" ? bestWorstLog : null),
          singleSolutions: [],
          mixedSolutions: [],
        };
      } else {
        ownedStatus = "needs_more";
      }
    }

    const allowedAttackShips = (allowedShipNames || []).filter(
      (name) => shipMap[name] && shipMap[name].attack > 0
    );

    if (allowedAttackShips.length === 0) {
      return {
        ok: false,
        error: "Select at least one combat-capable ship (attack > 0) in your unlocked ships.",
      };
    }

    const baseFleet = hasOwned ? ownedBase : null;

    // 1. Single-ship solutions (from scratch, or single-ship add-ons on top of ownedBase)
    const singleSolutions = [];
    for (const shipName of allowedAttackShips) {
      const sol = findMinSingleShip(shipName, defenderSpec, attackerTech, opts, deps, baseFleet);
      if (sol) singleSolutions.push(sol);
    }

    singleSolutions.sort((a, b) => {
      if (a.metricScore !== b.metricScore) return a.metricScore - b.metricScore;
      return a.evaluation.avgLossWeighted - b.evaluation.avgLossWeighted;
    });

    // 2. Mixed-fleet candidates (front-screen + counter, dual-counter, carrier-assisted)
    const mixedSolutions = [];
    if (opts.includeMixed && allowedAttackShips.length >= 2) {
      // Rank allowed ships by counter synergy
      const rankedCounters = allowedAttackShips
        .map((name) => ({
          name,
          ship: shipMap[name],
          synergy: scoreCounterSynergy(
            shipMap[name],
            defenderSpec,
            shipMap,
            defenseMap,
            data.resource_weights
          ),
        }))
        .sort((a, b) => b.synergy - a.synergy);

      // Best single-ship winners (top 2)
      const topSingleNames = singleSolutions.slice(0, 2).map((s) => s.label);
      const topCounterNames = rankedCounters.slice(0, 3).map((c) => c.name);

      // Front screens (priority 1) available
      const screens = allowedAttackShips
        .filter((n) => shipMap[n].priority === 1)
        .sort((a, b) => {
          const sa = shipMap[a];
          const sb = shipMap[b];
          const ca = engine.computeFleetCost({ [a]: 1 }, shipMap, data.resource_weights).weightedTotal;
          const cb = engine.computeFleetCost({ [b]: 1 }, shipMap, data.resource_weights).weightedTotal;
          return (sb.defense + sb.shield) / cb - (sa.defense + sa.shield) / ca;
        });

      const candidateTemplates = [];
      const seenKey = new Set();
      const addTemplate = (map) => {
        const keys = Object.keys(map).sort();
        if (keys.length < 2) return;
        const sig = keys.map((k) => `${k}:${map[k].toFixed(2)}`).join("|");
        if (!seenKey.has(sig)) {
          seenKey.add(sig);
          candidateTemplates.push(map);
        }
      };

      // Screen + Main hitter pairs (key Per Regna tactic: front screen soaks while P2 deals damage)
      const mainHitters = Array.from(new Set([...topSingleNames, ...topCounterNames]))
        .filter((n) => shipMap[n].priority !== 1)
        .slice(0, 3);

      for (const scr of screens.slice(0, 3)) {
        for (const main of mainHitters) {
          addTemplate({ [scr]: 0.25, [main]: 0.75 });
          addTemplate({ [scr]: 0.5, [main]: 0.5 });
        }
      }

      // 3-ship balanced fleet: Front Screen + Top 2 Heavy/Counter hitters
      if (screens.length >= 1 && mainHitters.length >= 2) {
        addTemplate({ [screens[0]]: 0.3, [mainHitters[0]]: 0.4, [mainHitters[1]]: 0.3 });
      }

      // If enemy has defenses and Bomber/Dreadnought is unlocked, blend Bomber + Screen + Counter
      const hasDefenses = defenderSpec.defenses && Object.values(defenderSpec.defenses).some((v) => v > 0);
      if (hasDefenses && allowedAttackShips.includes("Bomber")) {
        if (screens.length >= 1) addTemplate({ [screens[0]]: 0.35, Bomber: 0.65 });
        if (mainHitters.length >= 1 && mainHitters[0] !== "Bomber") {
          addTemplate({ Bomber: 0.4, [mainHitters[0]]: 0.6 });
        }
        if (screens.length >= 1 && mainHitters.length >= 1 && mainHitters[0] !== "Bomber") {
          addTemplate({ [screens[0]]: 0.25, Bomber: 0.35, [mainHitters[0]]: 0.4 });
        }
      }

      // Top 2 counters blended
      if (topCounterNames.length >= 2) {
        addTemplate({ [topCounterNames[0]]: 0.5, [topCounterNames[1]]: 0.5 });
      }
      // Top 2 single-ship winners blended (works great in both win100 and flawless modes)
      if (topSingleNames.length >= 2) {
        addTemplate({ [topSingleNames[0]]: 0.3, [topSingleNames[1]]: 0.7 });
        addTemplate({ [topSingleNames[0]]: 0.5, [topSingleNames[1]]: 0.5 });
        addTemplate({ [topSingleNames[0]]: 0.7, [topSingleNames[1]]: 0.3 });
      }
      if (singleSolutions.length >= 3) {
        const s0 = singleSolutions[0].label;
        const s1 = singleSolutions[1].label;
        const s2 = singleSolutions[2].label;
        addTemplate({ [s0]: 0.5, [s2]: 0.5 });
        addTemplate({ [s0]: 0.4, [s1]: 0.35, [s2]: 0.25 });
      }

      // In Flawless (Zero Losses) mode: pair highest shield-per-cost ships with highest DPS/counter finishers
      if (opts.goal === "flawless") {
        const shieldAnchors = allowedAttackShips
          .slice()
          .sort((a, b) => {
            const sa = shipMap[a];
            const sb = shipMap[b];
            const ca = engine.computeFleetCost({ [a]: 1 }, shipMap, data.resource_weights).weightedTotal;
            const cb = engine.computeFleetCost({ [b]: 1 }, shipMap, data.resource_weights).weightedTotal;
            return sb.shield / cb - sa.shield / ca;
          })
          .slice(0, 2);

        for (const anchor of shieldAnchors) {
          for (const fin of topCounterNames.slice(0, 3)) {
            if (anchor !== fin) {
              addTemplate({ [anchor]: 0.7, [fin]: 0.3 });
              addTemplate({ [anchor]: 0.5, [fin]: 0.5 });
            }
          }
        }
      }

      // Carrier RF-cancel + best counter (if Carrier is allowed)
      if (allowedAttackShips.includes("Carrier") && topSingleNames[0] && topSingleNames[0] !== "Carrier") {
        addTemplate({ Carrier: 0.2, [topSingleNames[0]]: 0.8 });
      }

      // Support Vessel + best counter (if Support Vessel is allowed)
      if (
        allowedAttackShips.includes("Support Vessel") &&
        topSingleNames[0] &&
        topSingleNames[0] !== "Support Vessel"
      ) {
        addTemplate({ "Support Vessel": 0.15, [topSingleNames[0]]: 0.85 });
      }

      const dedupMixed = new Map();
      const mixedDeadline = Date.now() + 2500;
      for (const tpl of candidateTemplates) {
        if (Date.now() > mixedDeadline && dedupMixed.size >= 3) break;
        const sol = optimizeMixedTemplate(tpl, defenderSpec, attackerTech, opts, deps, baseFleet);
        if (sol && sol.kind === "mixed") {
          const fleetKey = Object.keys(sol.additional)
            .sort()
            .map((k) => `${k}=${sol.additional[k]}`)
            .join(",");
          if (!dedupMixed.has(fleetKey)) {
            dedupMixed.set(fleetKey, sol);
          }
        }
      }
      mixedSolutions.push(...dedupMixed.values());
      mixedSolutions.sort((a, b) => {
        if (a.metricScore !== b.metricScore) return a.metricScore - b.metricScore;
        return a.evaluation.avgLossWeighted - b.evaluation.avgLossWeighted;
      });
    }

    const allCandidates = [...singleSolutions, ...mixedSolutions].sort((a, b) => {
      if (a.metricScore !== b.metricScore) return a.metricScore - b.metricScore;
      return a.evaluation.avgLossWeighted - b.evaluation.avgLossWeighted;
    });

    if (allCandidates.length === 0) {
      return {
        ok: false,
        error: "Could not find a fleet within search limits that meets the 100% target.",
      };
    }

    const best = allCandidates[0];
    // Run a detailed battle log for the best fleet (worst-case & average)
    const bestWorstLog = engine.simulateBattle(
      { ships: best.fleet, tech: attackerTech },
      defenderSpec,
      { mode: "worstCase", data, recordLog: true }
    );
    const bestAvgLog = engine.simulateBattle(
      { ships: best.fleet, tech: attackerTech },
      defenderSpec,
      { mode: "average", data, recordLog: true }
    );

    const bestMixed = mixedSolutions.length > 0 ? mixedSolutions[0] : null;
    const bestMixedWorstLog = bestMixed
      ? engine.simulateBattle(
          { ships: bestMixed.fleet, tech: attackerTech },
          defenderSpec,
          { mode: "worstCase", data, recordLog: true }
        )
      : null;

    // Also compute a balanced mix using ALL selected ship types (minimum of each)
    const allSelectedMix =
      allowedAttackShips.length >= 2
        ? findAllSelectedMix(allowedAttackShips, defenderSpec, attackerTech, opts, deps, baseFleet, null)
        : null;
    const allSelectedMixWorstLog = allSelectedMix
      ? engine.simulateBattle(
          { ships: allSelectedMix.fleet, tech: attackerTech },
          defenderSpec,
          { mode: "worstCase", data, recordLog: true }
        )
      : null;

    return {
      ok: true,
      goal: opts.goal,
      metric: opts.metric,
      ownedStatus,
      ownedBase,
      ownedAloneEval,
      best,
      bestWorstLog,
      bestAvgLog,
      allSelectedMix,
      allSelectedMixWorstLog,
      bestMixed,
      bestMixedWorstLog,
      singleSolutions,
      mixedSolutions: mixedSolutions.slice(0, 8),
    };
  }

  function parseCompactNumber(raw) {
    if (!raw) return NaN;
    const cleaned = String(raw).trim().replace(/,/g, "").replace(/\s+/g, "");
    const m = cleaned.match(/^([0-9]+(?:\.[0-9]+)?)\s*([kmbt])?$/i);
    if (!m) return NaN;
    let val = parseFloat(m[1]);
    if (!Number.isFinite(val)) return NaN;
    const suffix = (m[2] || "").toLowerCase();
    if (suffix === "k") val *= 1e3;
    else if (suffix === "m") val *= 1e6;
    else if (suffix === "b") val *= 1e9;
    else if (suffix === "t") val *= 1e12;
    return Math.round(val);
  }

  /**
   * Parses pasted text from an in-game scout report into { ships, defenses, tech, matchedCount, skippedProtected }.
   * Supports:
   * - Real in-game multi-line format:
   *     "Laser Turret:\n16.4k"
   *     "Cruiser:\n76k"
   *     "Weapon Systems:\n15"  or  "Weapon Systems:\nLv. 15"
   * - Single-line formats:
   *     "Fighter: 50", "50 Fighter", "Fighter x50", "Fighter 16.4k", "Weapon Systems: Lvl 15", "Shield Technology 12"
   * - Compact suffixes: k, M, B, T (with decimals like 16.4k, 60.8k, 1.2M)
   */
  function parseScoutReportText(text, data) {
    const d = data || (typeof globalThis !== "undefined" && globalThis.PER_REGNA_DATA);
    const ships = {};
    const defenses = {};
    const tech = {};
    if (!text || !d) return { ships, defenses, tech, matchedCount: 0, skippedProtected: 0 };

    // Sort longest names first so "Heavy Cruiser" matches before "Cruiser",
    // "Advanced Weapon Systems" before "Weapon Systems", etc.
    const allUnits = [
      ...d.ships.map((s) => ({ name: s.name, kind: "ship" })),
      ...d.defenses.map((def) => ({ name: def.name, kind: "defense" })),
      ...(d.combat_research || []).map((r) => ({ name: r.name, kind: "tech" })),
    ].sort((a, b) => b.name.length - a.name.length);

    const numToken = "([0-9][0-9,]*(?:\\.[0-9]+)?\\s*[kmbt]?)";
    const lvlPrefix = "(?:(?:level|lvl|lv|l)\\.?\\s*)?";
    const pureNumRe = new RegExp(`^${lvlPrefix}${numToken}$`, "i");

    let matchedCount = 0;
    let skippedProtected = 0;
    let inProtectedSection = false;
    const lines = text.split(/\r?\n/).map((l) => l.trim());

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      if (!line) continue;

      // Track section headers (EN & FR) so Protected Ships (hangar-protected, non-combat) are not added to the fight
      if (/^(protected\s+ships|vaisseaux\s+prot[eé]g[eé]s)\b/i.test(line)) {
        inProtectedSection = true;
        continue;
      }
      if (
        /^(unprotected\s+ships|vaisseaux\s+non\s+prot[eé]g[eé]s|defenses|d[eé]fenses|planetary\s+defenses|stationed\s+fleets?|fleet|flotte|ships|vaisseaux|research|recherches?|battle\s+research|technolog(?:y|ies))\b/i.test(
          line
        )
      ) {
        inProtectedSection = false;
        continue;
      }

      for (const unit of allUnits) {
        const escaped = unit.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const prefixOpt = unit.kind === "tech" ? lvlPrefix : "";

        // Pattern 1 (same line): "Unit Name [: - x tab spaces] [Lv.] 16.4k"
        const reAfter = new RegExp(
          `(?:^|[^a-z0-9])${escaped}s?\\s*[:\\-–—x×\\t ]\\s*${prefixOpt}${numToken}(?:$|[^a-z0-9])`,
          "i"
        );
        // Pattern 2 (same line): "16.4k [x] Unit Name" (ships/defenses)
        const reBefore =
          unit.kind !== "tech"
            ? new RegExp(
                `(?:^|[^a-z0-9])${numToken}\\s*[x×]?\\s*${escaped}s?(?:$|[^a-z0-9])`,
                "i"
              )
            : null;
        // Pattern 3 (multiline in-game format): "Unit Name:" on this line, "[Lv.] 16.4k" on next non-empty line
        const reNameOnly = new RegExp(`^${escaped}s?\\s*:?$`, "i");

        let num = NaN;
        const mSame = line.match(reAfter) || (reBefore ? line.match(reBefore) : null);
        if (mSame) {
          num = parseCompactNumber(mSame[1]);
        } else if (reNameOnly.test(line)) {
          // Look ahead to the next non-empty line for a pure number (or "Lv. 15" for tech)
          let nextIdx = i + 1;
          while (nextIdx < lines.length && !lines[nextIdx]) nextIdx++;
          if (nextIdx < lines.length) {
            const mNext = lines[nextIdx].match(pureNumRe);
            if (mNext) {
              num = parseCompactNumber(mNext[1]);
              if (Number.isFinite(num) && num > 0) {
                i = nextIdx; // Consume the number line
              }
            }
          }
        }

        if (Number.isFinite(num) && num > 0) {
          if (inProtectedSection && unit.kind === "ship") {
            skippedProtected++;
          } else {
            if (unit.kind === "ship") {
              ships[unit.name] = (ships[unit.name] || 0) + num;
            } else if (unit.kind === "defense") {
              defenses[unit.name] = (defenses[unit.name] || 0) + num;
            } else {
              tech[unit.name] = Math.min(200, Math.round(num));
            }
            matchedCount++;
          }
          // Strip matched unit name so shorter substrings don't double-match on the same line
          line = line.replace(new RegExp(escaped + "s?", "ig"), " ");
        }
      }
    }

    return { ships, defenses, tech, matchedCount, skippedProtected };
  }

  const api = {
    findMinimumFleet,
    findMinSingleShip,
    parseScoutReportText,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.PerRegnaOptimizer = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
