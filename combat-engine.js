// Per Regna Combat Engine
// Models Per Regna's 6-round combat system:
// - Echelon targeting priority (Front P1 -> Mid P2 -> Rear P3) & Dome-first defense targeting
// - Shared side shield pool with per-round regeneration & degradation
// - OGame-style Rapid Fire (cap x40, no overkill splash, Carrier RF screen cancel)
// - Battle Research bonuses, Defense Dome damage reduction, Support Vessel repairs
// - Deterministic worst-case mode + Monte Carlo verification for true 100% win checks

(function (root) {
  "use strict";

  const CAPITAL_SHIPS = new Set([
    "Battleship",
    "Dreadnought",
    "Carrier",
    "Battlecruiser",
    "Titan",
    "Colossus",
  ]);

  const ENERGY_WEAPON_SHIPS = new Set([
    "Cruiser",
    "Destroyer",
    "Bomber",
    "Heavy Cruiser",
  ]);

  const DOME_DEFENSES = new Set([
    "Small Shield Dome",
    "Large Shield Dome",
    "Planetary Dome",
  ]);

  const MAX_ROUNDS = 6;
  const RF_CAP = 40;

  // Mulberry32 fast seeded PRNG
  function createRng(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function getCatalog(data) {
    const d = data || (typeof globalThis !== "undefined" && globalThis.PER_REGNA_DATA);
    if (!d) throw new Error("PER_REGNA_DATA not loaded.");
    const shipMap = Object.create(null);
    const defenseMap = Object.create(null);
    for (const s of d.ships) shipMap[s.name] = s;
    for (const def of d.defenses) defenseMap[def.name] = def;
    return { data: d, shipMap, defenseMap };
  }

  function getTechLevel(tech, name) {
    if (!tech) return 0;
    const v = Number(tech[name] || 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  }

  function computeShipStats(ship, tech, isDefender, round, vsDefense) {
    const ws = getTechLevel(tech, "Weapon Systems");
    const kw = getTechLevel(tech, "Kinetic Warfare");
    const ew = getTechLevel(tech, "Energy Weapons");
    const aws = getTechLevel(tech, "Advanced Weapon Systems");
    const csd = getTechLevel(tech, "Capital Ship Doctrine");
    const te = getTechLevel(tech, "Titan Engineering");
    const ft = getTechLevel(tech, "Formation Tactics");
    const ss = getTechLevel(tech, "Sustained Suppression");
    const os = getTechLevel(tech, "Orbital Supremacy");
    const sr = getTechLevel(tech, "Siege Resistance");
    const dw = getTechLevel(tech, "Defensive Warfare");
    const gs = getTechLevel(tech, "Guardian Supremacy");
    const sd = getTechLevel(tech, "Stronghold Doctrine");
    const fp = getTechLevel(tech, "Fleet Preservation");
    const st = getTechLevel(tech, "Shield Technology");
    const sm = getTechLevel(tech, "Shield Matrix");

    const isCap = CAPITAL_SHIPS.has(ship.name);
    const isTitan = ship.name === "Titan";
    const isEnergy = ENERGY_WEAPON_SHIPS.has(ship.name);

    let atkMult =
      1 +
      0.015 * ws +
      0.02 * kw +
      0.02 * aws +
      (isEnergy ? 0.02 * ew : 0) +
      (isCap ? 0.025 * csd : 0) +
      (isTitan ? 0.02 * te : 0);

    if (round === 1 && ft > 0) {
      atkMult += 0.01 * ft;
    }
    if (round >= 3 && ss > 0) {
      atkMult += 0.02 * ss * ((round - 2) / 4);
    }
    if (vsDefense && !isDefender && os > 0) {
      atkMult += 0.03 * os;
    }
    if (isDefender) {
      atkMult += 0.015 * sr + 0.02 * dw + 0.02 * gs;
      if (round >= 3 && sd > 0) {
        atkMult += 0.015 * sd * ((round - 2) / 4);
      }
    }

    const hpMult =
      1 +
      0.015 * fp +
      (isCap ? 0.015 * csd : 0) +
      (isTitan ? 0.02 * te : 0);

    const shdMult = 1 + 0.01 * st + 0.005 * sm;

    return {
      attack: ship.attack * atkMult,
      hp: ship.defense * hpMult,
      shield: ship.shield * shdMult,
    };
  }

  function computeDefenseStats(def, tech, round) {
    const de = getTechLevel(tech, "Defense Engineering");
    const af = getTechLevel(tech, "Advanced Fortifications");
    const pb = getTechLevel(tech, "Planetary Bastion");
    const st = getTechLevel(tech, "Shield Technology");
    const sdd = getTechLevel(tech, "Shield Dome Doctrine");
    const sd = getTechLevel(tech, "Stronghold Doctrine");

    const isDome = DOME_DEFENSES.has(def.name);
    let atkMult = 1 + 0.06 * de + 0.07 * af + 0.07 * pb;
    if (round >= 3 && sd > 0) {
      atkMult += 0.015 * sd * ((round - 2) / 4);
    }
    const hpMult = 1 + 0.05 * de + 0.08 * af + 0.06 * pb;
    const shdMult = 1 + 0.01 * st + (isDome ? 0.05 * sdd : 0);

    return {
      attack: def.attack * atkMult,
      hp: def.hp * hpMult,
      shield: def.shield * shdMult,
    };
  }

  function getCarrierRfReduction(targetSide) {
    const carriers = targetSide.ships["Carrier"] || 0;
    if (carriers <= 0) return 0;
    let totalUnits = 0;
    for (const k in targetSide.ships) totalUnits += targetSide.ships[k];
    if (totalUnits <= 0) return 0;
    const coverage = Math.min(1, (carriers * 20) / totalUnits);
    const cancelPts = Math.min(3, carriers * 2) * coverage;
    // Screens cancel at most half of the attacker's RF advantage
    return Math.min(0.5, (cancelPts / 3) * 0.5);
  }

  function getEffectiveRf(shooterDef, targetName, rfReduction) {
    const rawRf = (shooterDef.rapid_fire && shooterDef.rapid_fire[targetName]) || 1;
    if (rawRf <= 1) return 1;
    const capped = Math.min(RF_CAP, rawRf);
    return 1 + (capped - 1) * (1 - rfReduction);
  }

  // Compute target priority shares for ships (Priority 1 Front -> 2 Mid -> 3 Rear)
  function computeShipTargetShares(shipCounts, shipMap, rng, worstCaseTarget) {
    const tiers = { 1: [], 2: [], 3: [] };
    const tierCounts = { 1: 0, 2: 0, 3: 0 };

    for (const name in shipCounts) {
      const count = shipCounts[name];
      if (count <= 0) continue;
      const s = shipMap[name];
      if (!s) continue;
      const p = s.priority || 2;
      tiers[p].push({ name, count });
      tierCounts[p] += count;
    }

    const activeTiers = [1, 2, 3].filter((p) => tierCounts[p] > 0);
    const shares = Object.create(null);
    if (activeTiers.length === 0) return shares;

    // Wiki: When front exists, front takes ~60-98.5% (calibrated to real in-game battle: ~92-93% Front, ~6.7% Mid, ~0.3% Rear).
    // Within a tier, damage splits by ship count.
    let tierShare = { 1: 0, 2: 0, 3: 0 };
    if (activeTiers.length === 1) {
      tierShare[activeTiers[0]] = 1.0;
    } else if (tierCounts[1] > 0) {
      // Front exists
      const baseFront = 0.925;
      const jitter = rng ? (rng() - 0.5) * 0.08 : (worstCaseTarget ? -0.025 : 0);
      const frontRatio = Math.max(0.6, Math.min(0.985, baseFront + jitter));
      if (tierCounts[2] > 0 && tierCounts[3] > 0) {
        tierShare[1] = frontRatio;
        tierShare[2] = (1 - frontRatio) * 0.96;
        tierShare[3] = (1 - frontRatio) * 0.04;
      } else if (tierCounts[2] > 0) {
        tierShare[1] = frontRatio;
        tierShare[2] = 1 - frontRatio;
      } else {
        tierShare[1] = Math.min(0.985, frontRatio + 0.04);
        tierShare[3] = 1 - tierShare[1];
      }
    } else {
      // No front: Mid (2) + Rear (3)
      const baseMid = 0.95;
      const jitter = rng ? (rng() - 0.5) * 0.05 : 0;
      tierShare[2] = Math.max(0.80, Math.min(0.985, baseMid + jitter));
      tierShare[3] = 1 - tierShare[2];
    }

    for (const p of activeTiers) {
      const total = tierCounts[p];
      for (const entry of tiers[p]) {
        shares[entry.name] = tierShare[p] * (entry.count / total);
      }
    }
    return shares;
  }

  // Compute target shares for defenses (Dome-first, then armed turrets by count)
  function computeDefenseTargetShares(defCounts) {
    const domes = [];
    const turrets = [];
    let domeCount = 0;
    let turretCount = 0;

    for (const name in defCounts) {
      const count = defCounts[name];
      if (count <= 0) continue;
      if (DOME_DEFENSES.has(name)) {
        domes.push({ name, count });
        domeCount += count;
      } else {
        turrets.push({ name, count });
        turretCount += count;
      }
    }

    const shares = Object.create(null);
    if (domeCount > 0 && turretCount > 0) {
      // Domes soak first (~85% of defense-bound fire while standing)
      for (const d of domes) shares[d.name] = 0.85 * (d.count / domeCount);
      for (const t of turrets) shares[t.name] = 0.15 * (t.count / turretCount);
    } else if (domeCount > 0) {
      for (const d of domes) shares[d.name] = d.count / domeCount;
    } else if (turretCount > 0) {
      for (const t of turrets) shares[t.name] = t.count / turretCount;
    }
    return shares;
  }

  function sumCounts(obj) {
    let total = 0;
    for (const k in obj) total += obj[k];
    return total;
  }

  function cloneCounts(obj) {
    const out = Object.create(null);
    if (!obj) return out;
    for (const k in obj) {
      const v = Math.floor(Number(obj[k]) || 0);
      if (v > 0) out[k] = v;
    }
    return out;
  }

  function computeFleetCost(shipCounts, shipMap, weights) {
    const res = {
      steel: 0,
      quartz: 0,
      gas: 0,
      silicium: 0,
      iridium: 0,
      elerium: 0,
    };
    let rawTotal = 0;
    let weightedTotal = 0;
    let shipCount = 0;
    let cargoTotal = 0;
    let fuelTotal = 0;

    for (const name in shipCounts) {
      const count = shipCounts[name];
      if (count <= 0) continue;
      const s = shipMap[name];
      if (!s) continue;
      shipCount += count;
      cargoTotal += (s.cargo || 0) * count;
      fuelTotal += (s.fuel || 0) * count;
      const cost = s.cost || {};
      for (const r in cost) {
        const amt = cost[r] * count;
        res[r] = (res[r] || 0) + amt;
        rawTotal += amt;
        weightedTotal += amt * (weights[r] || 1);
      }
    }

    return {
      resources: res,
      rawTotal,
      weightedTotal,
      shipCount,
      cargoTotal,
      fuelTotal,
    };
  }

  /**
   * Resolves one volley from `shooters` against `targetSide` (ships + optional defenses).
   * Enforces:
   * - Single shared shield pool on targetSide
   * - Defense dome damage reduction (x0.80 Planetary Dome, x0.92 Small/Large Dome)
   * - OGame-style Rapid Fire (no overkill splash; shots capped by count * effectiveRF)
   * - Escalation when front tier is wiped out
   */
  function resolveVolley(
    shooters,
    targetSide,
    targetTech,
    targetIsDefender,
    round,
    damageVariance,
    shieldPoolRemaining,
    shipMap,
    defenseMap,
    rng,
    worstCase
  ) {
    const targetShips = targetSide.ships;
    const targetDefs = targetSide.defenses;
    const shipTotal = sumCounts(targetShips);
    const defTotal = sumCounts(targetDefs);
    if (shipTotal + defTotal === 0) {
      return {
        rawDamage: 0,
        shieldAbsorbed: 0,
        hullDamage: 0,
        killsShips: Object.create(null),
        killsDefs: Object.create(null),
        shieldPoolRemaining,
      };
    }

    const rfReduction = getCarrierRfReduction(targetSide);

    // Split fire between enemy ships and enemy defenses if both exist.
    // Calibrated against real in-game battles: when both ships and defenses are present,
    // defenses absorb a meaningful share (~25-35%) so ships aren't 1-round wiped while turrets sit untouched.
    let shipSplit = 1.0;
    let defSplit = 0.0;
    if (shipTotal > 0 && defTotal > 0) {
      const rawRatio = shipTotal / (shipTotal + defTotal);
      shipSplit = Math.max(0.25, Math.min(0.72, rawRatio));
      defSplit = 1 - shipSplit;
    } else if (defTotal > 0) {
      shipSplit = 0.0;
      defSplit = 1.0;
    }

    const shipShares = shipTotal > 0
      ? computeShipTargetShares(targetShips, shipMap, rng, worstCase)
      : Object.create(null);
    const defShares = defTotal > 0
      ? computeDefenseTargetShares(targetDefs)
      : Object.create(null);

    // Defense dome mitigation multiplier
    let defMitigation = 1.0;
    if (defTotal > 0) {
      if ((targetDefs["Planetary Dome"] || 0) > 0) defMitigation *= 0.80;
      if ((targetDefs["Small Shield Dome"] || 0) > 0 || (targetDefs["Large Shield Dome"] || 0) > 0) {
        defMitigation *= 0.92;
      }
    }

    // Build combined target list with shares and stats
    const targets = [];
    for (const name in shipShares) {
      const s = shipMap[name];
      const stats = computeShipStats(s, targetTech, targetIsDefender, round, false);
      targets.push({
        kind: "ship",
        name,
        alive: targetShips[name],
        hp: stats.hp,
        share: shipShares[name] * shipSplit,
        priority: s.priority || 2,
        mitigation: 1.0,
      });
    }
    for (const name in defShares) {
      const d = defenseMap[name];
      const stats = computeDefenseStats(d, targetTech, round);
      targets.push({
        kind: "defense",
        name,
        alive: targetDefs[name],
        hp: stats.hp,
        share: defShares[name] * defSplit,
        priority: DOME_DEFENSES.has(name) ? 1 : 2,
        mitigation: defMitigation,
      });
    }

    // Pass 1: Compute total raw volley damage across all shooters & targets to apply shared shield absorb
    let totalRawDamage = 0;
    const shotPlan = []; // { targetIdx, shots, dmgPerShot }

    for (const sh of shooters) {
      if (sh.count <= 0 || sh.attack <= 0) continue;
      for (let ti = 0; ti < targets.length; ti++) {
        const t = targets[ti];
        if (t.share <= 0 || t.alive <= 0) continue;

        const effRf = getEffectiveRf(sh.catalog, t.name, rfReduction);
        // Expected shots from this shooter group into this target type
        const shots = sh.count * t.share * effRf;
        const atkForTarget =
          t.kind === "defense" ? sh.attackVsDefense : sh.attack;
        const dmgPerShot = atkForTarget * damageVariance * t.mitigation;
        totalRawDamage += shots * dmgPerShot;
        shotPlan.push({ ti, shots, dmgPerShot, effRf });
      }
    }

    // Shared shield absorb: shields absorb incoming damage up to the current degraded shield pool.
    // Hull takes damage only when incoming fire exceeds the remaining shield pool (e.g. after shield degradation in Round 2+).
    const shieldAbsorbed = Math.min(shieldPoolRemaining, totalRawDamage);
    const newShieldPool = shieldPoolRemaining - shieldAbsorbed;
    const passThrough =
      totalRawDamage > 0 ? Math.max(0, (totalRawDamage - shieldAbsorbed) / totalRawDamage) : 0;

    // Pass 2: Apply hull hits with NO overkill splash.
    // Unused base shots (stripped of RF multiplier) from a wiped target can spill to other units
    // in the same tier (or deeper if no front screen existed), preventing 1-round RF chain-wipes.
    const killsByIdx = new Array(targets.length).fill(0);
    const woundByIdx = new Array(targets.length).fill(0);
    const sameTierOverflow = []; // { priority, shots, dmgPerShot }

    for (let i = 0; i < shotPlan.length; i++) {
      const p = shotPlan[i];
      const t = targets[p.ti];
      const remainingAlive = t.alive - killsByIdx[p.ti];
      const effectiveShotDmg = p.dmgPerShot * passThrough;
      if (effectiveShotDmg <= 0) continue;

      if (remainingAlive <= 0) {
        sameTierOverflow.push({ priority: t.priority, shots: p.shots / (p.effRf || 1), dmgPerShot: effectiveShotDmg });
        continue;
      }

      if (effectiveShotDmg >= t.hp) {
        // One-shot kill: each shot kills at most 1 unit (overkill wasted)
        const possibleKills = Math.floor(p.shots + 1e-9);
        const fracShot = p.shots - possibleKills;
        const actualKills = Math.min(remainingAlive, possibleKills);
        killsByIdx[p.ti] += actualKills;

        let unusedShots = p.shots - actualKills;
        if (actualKills < remainingAlive && fracShot > 0) {
          woundByIdx[p.ti] += fracShot * t.hp;
          if (woundByIdx[p.ti] >= t.hp) {
            killsByIdx[p.ti] += 1;
            woundByIdx[p.ti] -= t.hp;
            unusedShots = Math.max(0, unusedShots - fracShot);
          } else {
            unusedShots = 0;
          }
        }
        if (unusedShots > 0.01 && killsByIdx[p.ti] >= t.alive) {
          sameTierOverflow.push({
            priority: t.priority,
            shots: unusedShots / (p.effRf || 1),
            dmgPerShot: effectiveShotDmg,
          });
        }
      } else {
        // Multi-shot chip: shots accumulate on wounded units
        const totalChip = p.shots * effectiveShotDmg + woundByIdx[p.ti];
        const neededToWipe = remainingAlive * t.hp;
        if (totalChip >= neededToWipe) {
          killsByIdx[p.ti] = t.alive;
          woundByIdx[p.ti] = 0;
          const leftoverShots = (totalChip - neededToWipe) / effectiveShotDmg;
          if (leftoverShots > 0.01) {
            sameTierOverflow.push({
              priority: t.priority,
              shots: leftoverShots / (p.effRf || 1),
              dmgPerShot: effectiveShotDmg,
            });
          }
        } else {
          const kills = Math.floor(totalChip / t.hp);
          killsByIdx[p.ti] += kills;
          woundByIdx[p.ti] = totalChip - kills * t.hp;
        }
      }
    }

    // Pass 3: Spill unused non-RF shots ONLY to surviving targets in the SAME priority tier
    // (Front stays in Front, Mid stays in Mid, Rear stays in Rear — next tier becomes primary next round).
    if (sameTierOverflow.length > 0) {
      for (const ov of sameTierOverflow) {
        let shotsLeft = ov.shots;
        for (let ti = 0; ti < targets.length && shotsLeft > 0.01; ti++) {
          const t = targets[ti];
          if (t.priority !== ov.priority) continue;
          const rem = t.alive - killsByIdx[ti];
          if (rem <= 0) continue;

          if (ov.dmgPerShot >= t.hp) {
            const k = Math.min(rem, Math.floor(shotsLeft + 1e-9));
            killsByIdx[ti] += k;
            shotsLeft -= k;
          } else {
            const totalChip = shotsLeft * ov.dmgPerShot + woundByIdx[ti];
            const needed = rem * t.hp;
            if (totalChip >= needed) {
              killsByIdx[ti] = t.alive;
              woundByIdx[ti] = 0;
              shotsLeft = (totalChip - needed) / ov.dmgPerShot;
            } else {
              const k = Math.floor(totalChip / t.hp);
              killsByIdx[ti] += k;
              woundByIdx[ti] = totalChip - k * t.hp;
              shotsLeft = 0;
            }
          }
        }
      }
    }

    // Convert residual wounded damage into kill:
    // Ships with tiny (<15%) hull chip survive wounded rather than randomly exploding;
    // in worstCase mode, any >=15% chip against the attacker counts conservatively as a kill.
    for (let ti = 0; ti < targets.length; ti++) {
      const t = targets[ti];
      if (killsByIdx[ti] < t.alive && woundByIdx[ti] > 0) {
        const frac = woundByIdx[ti] / t.hp;
        if (rng) {
          if (frac >= 0.15 && rng() < frac) killsByIdx[ti] += 1;
        } else if (worstCase) {
          if (!targetIsDefender && frac >= 0.15) {
            killsByIdx[ti] += 1;
          }
        } else {
          if (frac >= 0.5) killsByIdx[ti] += 1;
        }
      }
    }

    const killsShips = Object.create(null);
    const killsDefs = Object.create(null);
    let totalHullDmg = 0;

    for (let ti = 0; ti < targets.length; ti++) {
      const t = targets[ti];
      const k = Math.min(t.alive, killsByIdx[ti]);
      if (k > 0) {
        totalHullDmg += k * t.hp;
        if (t.kind === "ship") killsShips[t.name] = k;
        else killsDefs[t.name] = k;
      }
    }

    return {
      rawDamage: totalRawDamage,
      shieldAbsorbed,
      hullDamage: totalHullDmg,
      killsShips,
      killsDefs,
      shieldPoolRemaining: newShieldPool,
    };
  }

  function applySupportRepairs(side, roundKillsShips, shipMap, tech, round) {
    const supportAlive = side.ships["Support Vessel"] || 0;
    if (supportAlive <= 0) return Object.create(null);

    // Each surviving Support Vessel restores at most 1 combat ship per round;
    // repair efficiency rises across rounds and is strongest on final round.
    const maxShipsRestored = supportAlive;
    const repairMult = 0.5 + 0.1 * round; // 0.6 in R1 -> 1.1 in R6
    const hullBudget = supportAlive * 12000 * repairMult;

    // Prioritize repairing highest-HP lost combat ships
    const lostEntries = [];
    for (const name in roundKillsShips) {
      const count = roundKillsShips[name];
      if (count <= 0) continue;
      const s = shipMap[name];
      if (!s || s.category !== "Combat") continue;
      const stats = computeShipStats(s, tech, false, round, false);
      lostEntries.push({ name, count, hp: stats.hp });
    }
    lostEntries.sort((a, b) => b.hp - a.hp);

    const restored = Object.create(null);
    let budgetLeft = hullBudget;
    let slotsLeft = maxShipsRestored;

    for (const entry of lostEntries) {
      if (slotsLeft <= 0 || budgetLeft < entry.hp) continue;
      const canRestore = Math.min(
        entry.count,
        slotsLeft,
        Math.floor(budgetLeft / entry.hp)
      );
      if (canRestore > 0) {
        restored[entry.name] = canRestore;
        side.ships[entry.name] = (side.ships[entry.name] || 0) + canRestore;
        slotsLeft -= canRestore;
        budgetLeft -= canRestore * entry.hp;
      }
    }
    return restored;
  }

  function computeSideShieldPool(side, tech, isDefender, round, degradation, shipMap, defenseMap) {
    let pool = 0;
    for (const name in side.ships) {
      const count = side.ships[name];
      if (count <= 0) continue;
      const stats = computeShipStats(shipMap[name], tech, isDefender, round, false);
      pool += count * stats.shield;
    }
    if (side.defenses) {
      for (const name in side.defenses) {
        const count = side.defenses[name];
        if (count <= 0) continue;
        const stats = computeDefenseStats(defenseMap[name], tech, round);
        pool += count * stats.shield;
      }
    }
    // Calibrated against 5 real in-game battle reports (including clean 1-round zero-defense snapshot):
    // Effective shield pool absorbs ~70% of raw catalog sum before per-round degradation.
    const factor = 0.70 * Math.max(0.25, 1 - degradation);
    return pool * factor;
  }

  function buildShooters(side, tech, isDefender, round, shipMap, defenseMap) {
    const shooters = [];
    for (const name in side.ships) {
      const count = side.ships[name];
      if (count <= 0) continue;
      const s = shipMap[name];
      if (!s || s.attack <= 0) continue;
      const stShip = computeShipStats(s, tech, isDefender, round, false);
      const stDef = isDefender
        ? stShip
        : computeShipStats(s, tech, false, round, true);
      shooters.push({
        kind: "ship",
        name,
        count,
        attack: stShip.attack,
        attackVsDefense: stDef.attack,
        catalog: s,
      });
    }
    if (side.defenses) {
      for (const name in side.defenses) {
        const count = side.defenses[name];
        if (count <= 0) continue;
        const d = defenseMap[name];
        if (!d || d.attack <= 0) continue;
        const st = computeDefenseStats(d, tech, round);
        shooters.push({
          kind: "defense",
          name,
          count,
          attack: st.attack,
          attackVsDefense: st.attack,
          catalog: d,
        });
      }
    }
    return shooters;
  }

  /**
   * Simulates a single Per Regna battle (up to 6 rounds).
   * @param {object} attackerSpec { ships: {name: count}, tech?: {} }
   * @param {object} defenderSpec { ships: {name: count}, defenses?: {name: count}, tech?: {} }
   * @param {object} options { mode?: 'worstCase'|'average'|'random', seed?: number, data?: object, recordLog?: boolean }
   */
  function simulateBattle(attackerSpec, defenderSpec, options) {
    const opts = options || {};
    const { data, shipMap, defenseMap } = getCatalog(opts.data);
    const mode = opts.mode || "average";
    const worstCase = mode === "worstCase";
    const rng = mode === "random" ? createRng(opts.seed || 1337) : null;
    const recordLog = opts.recordLog !== false;

    const atkInitialShips = cloneCounts(attackerSpec.ships);
    const defInitialShips = cloneCounts(defenderSpec.ships);
    const defInitialDefs = cloneCounts(defenderSpec.defenses);

    const atkSide = { ships: cloneCounts(atkInitialShips), defenses: Object.create(null) };
    const defSide = { ships: cloneCounts(defInitialShips), defenses: cloneCounts(defInitialDefs) };

    const atkTech = attackerSpec.tech || {};
    const defTech = defenderSpec.tech || {};

    let atkShieldDeg = 0;
    let defShieldDeg = 0;
    const roundsLog = [];
    let roundsFought = 0;

    for (let round = 1; round <= MAX_ROUNDS; round++) {
      const atkAliveBefore = sumCounts(atkSide.ships);
      const defAliveBefore = sumCounts(defSide.ships) + sumCounts(defSide.defenses);
      if (atkAliveBefore === 0 || defAliveBefore === 0) break;

      roundsFought = round;

      // Regenerate shields with degradation
      let atkShieldPool = computeSideShieldPool(
        atkSide, atkTech, false, round, atkShieldDeg, shipMap, defenseMap
      );
      const defShieldPool = computeSideShieldPool(
        defSide, defTech, true, round, defShieldDeg, shipMap, defenseMap
      );

      // EMP Emitter ("Temporary Shield Suppression"): living defender EMP Emitters suppress attacker shields
      const empAlive = (defSide.defenses && defSide.defenses["EMP Emitter"]) || 0;
      if (empAlive > 0 && atkShieldPool > 0) {
        const empSuppress = Math.min(0.15, 0.02 + 0.10 * (empAlive / (empAlive + 500)));
        atkShieldPool *= 1 - empSuppress;
      }

      // Build volleys simultaneously from start-of-round surviving units
      const atkShooters = buildShooters(atkSide, atkTech, false, round, shipMap, defenseMap);
      const defShooters = buildShooters(defSide, defTech, true, round, shipMap, defenseMap);

      const atkVar = worstCase ? 0.95 : rng ? 0.95 + rng() * 0.10 : 1.0;
      const defVar = worstCase ? 1.05 : rng ? 0.95 + rng() * 0.10 : 1.0;

      const atkVolley = resolveVolley(
        atkShooters, defSide, defTech, true, round, atkVar, defShieldPool, shipMap, defenseMap, rng, worstCase
      );
      const defVolley = resolveVolley(
        defShooters, atkSide, atkTech, false, round, defVar, atkShieldPool, shipMap, defenseMap, rng, worstCase
      );

      // Apply kills simultaneously
      for (const name in atkVolley.killsShips) {
        defSide.ships[name] = Math.max(0, (defSide.ships[name] || 0) - atkVolley.killsShips[name]);
        if (defSide.ships[name] === 0) delete defSide.ships[name];
      }
      for (const name in atkVolley.killsDefs) {
        defSide.defenses[name] = Math.max(0, (defSide.defenses[name] || 0) - atkVolley.killsDefs[name]);
        if (defSide.defenses[name] === 0) delete defSide.defenses[name];
      }
      for (const name in defVolley.killsShips) {
        atkSide.ships[name] = Math.max(0, (atkSide.ships[name] || 0) - defVolley.killsShips[name]);
        if (atkSide.ships[name] === 0) delete atkSide.ships[name];
      }

      // Support Vessel field repairs
      const atkRepaired = applySupportRepairs(atkSide, defVolley.killsShips, shipMap, atkTech, round);
      const defRepaired = applySupportRepairs(defSide, atkVolley.killsShips, shipMap, defTech, round);

      // Shield degradation for next round (base 8% + up to 14% stress degradation, capped at 75% total loss)
      // Calibrated jointly across all 4 real in-game battle reports (with and without EMP Emitters).
      const atkStress = atkShieldPool > 0 ? Math.min(1, defVolley.shieldAbsorbed / atkShieldPool) : 0;
      const defStress = defShieldPool > 0 ? Math.min(1, atkVolley.shieldAbsorbed / defShieldPool) : 0;
      atkShieldDeg = Math.min(0.75, atkShieldDeg + 0.08 + 0.14 * atkStress);
      defShieldDeg = Math.min(0.75, defShieldDeg + 0.08 + 0.14 * defStress);

      if (recordLog) {
        roundsLog.push({
          round,
          atkShieldPool: Math.round(atkShieldPool),
          defShieldPool: Math.round(defShieldPool),
          atkRawDamage: Math.round(atkVolley.rawDamage),
          defRawDamage: Math.round(defVolley.rawDamage),
          atkShieldAbsorbed: Math.round(defVolley.shieldAbsorbed),
          defShieldAbsorbed: Math.round(atkVolley.shieldAbsorbed),
          atkLosses: defVolley.killsShips,
          defShipLosses: atkVolley.killsShips,
          defDefenseLosses: atkVolley.killsDefs,
          atkRepaired,
          defRepaired,
          atkRemaining: cloneCounts(atkSide.ships),
          defShipsRemaining: cloneCounts(defSide.ships),
          defDefsRemaining: cloneCounts(defSide.defenses),
        });
      }

      if (sumCounts(atkSide.ships) === 0 || sumCounts(defSide.ships) + sumCounts(defSide.defenses) === 0) {
        break;
      }
    }

    const atkSurviving = sumCounts(atkSide.ships);
    const defSurviving = sumCounts(defSide.ships) + sumCounts(defSide.defenses);

    let winner = "draw";
    if (atkSurviving > 0 && defSurviving === 0) winner = "attacker";
    else if (defSurviving > 0 && atkSurviving === 0) winner = "defender";

    // Compute exact losses
    const atkLostShips = Object.create(null);
    let totalAtkLostCount = 0;
    for (const name in atkInitialShips) {
      const lost = atkInitialShips[name] - (atkSide.ships[name] || 0);
      if (lost > 0) {
        atkLostShips[name] = lost;
        totalAtkLostCount += lost;
      }
    }

    const defLostShips = Object.create(null);
    for (const name in defInitialShips) {
      const lost = defInitialShips[name] - (defSide.ships[name] || 0);
      if (lost > 0) defLostShips[name] = lost;
    }

    const defLostDefs = Object.create(null);
    for (const name in defInitialDefs) {
      const lost = defInitialDefs[name] - (defSide.defenses[name] || 0);
      if (lost > 0) defLostDefs[name] = lost;
    }

    const fleetCost = computeFleetCost(atkInitialShips, shipMap, data.resource_weights);
    const lossCost = computeFleetCost(atkLostShips, shipMap, data.resource_weights);

    return {
      winner,
      roundsFought,
      flawless: winner === "attacker" && totalAtkLostCount === 0,
      attackerRemaining: atkSide.ships,
      attackerLost: atkLostShips,
      attackerLostCount: totalAtkLostCount,
      defenderShipsRemaining: defSide.ships,
      defenderDefsRemaining: defSide.defenses,
      defenderShipsLost: defLostShips,
      defenderDefsLost: defLostDefs,
      fleetCost,
      lossCost,
      roundsLog,
    };
  }

  /**
   * Evaluates a fleet with worst-case deterministic check + N Monte Carlo trials
   * to verify true 100% win rate (or 100% flawless rate).
   */
  function evaluateFleet(attackerSpec, defenderSpec, options) {
    const opts = options || {};
    const trials = opts.trials !== undefined ? opts.trials : 40;
    const goal = opts.goal || "win100"; // 'win100' | 'flawless'

    // Fast fail on deterministic worst-case first
    const worst = simulateBattle(attackerSpec, defenderSpec, {
      mode: "worstCase",
      data: opts.data,
      recordLog: false,
    });

    if (opts.fastCheck) {
      const worstOk = goal === "flawless" ? worst.flawless : worst.winner === "attacker";
      if (!worstOk) {
        return {
          passed: false,
          winRate: 0,
          flawlessRate: 0,
          worstCase: worst,
          avgLossCount: worst.attackerLostCount,
          avgLossWeighted: worst.lossCost.weightedTotal,
        };
      }
    }

    let wins = worst.winner === "attacker" ? 1 : 0;
    let flawlesses = worst.flawless ? 1 : 0;
    let totalLostCount = worst.attackerLostCount;
    let totalLostWeighted = worst.lossCost.weightedTotal;
    let totalRounds = worst.roundsFought;

    for (let i = 0; i < trials; i++) {
      const res = simulateBattle(attackerSpec, defenderSpec, {
        mode: "random",
        seed: 10007 + i * 7919,
        data: opts.data,
        recordLog: false,
      });
      if (res.winner === "attacker") wins++;
      if (res.flawless) flawlesses++;
      totalLostCount += res.attackerLostCount;
      totalLostWeighted += res.lossCost.weightedTotal;
      totalRounds += res.roundsFought;
    }

    const totalRuns = trials + 1;
    const winRate = wins / totalRuns;
    const flawlessRate = flawlesses / totalRuns;
    const passed =
      goal === "flawless"
        ? worst.flawless && flawlesses === totalRuns
        : worst.winner === "attacker" && wins === totalRuns;

    return {
      passed,
      winRate,
      flawlessRate,
      worstCase: worst,
      avgLossCount: totalLostCount / totalRuns,
      avgLossWeighted: totalLostWeighted / totalRuns,
      avgRounds: totalRounds / totalRuns,
    };
  }

  const api = {
    simulateBattle,
    evaluateFleet,
    computeFleetCost,
    computeShipStats,
    computeDefenseStats,
    getCatalog,
    DOME_DEFENSES,
    CAPITAL_SHIPS,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.PerRegnaCombat = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
