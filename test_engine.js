// Automated verification suite for Per Regna Combat Engine & Optimizer
const assert = require("assert");
const DATA = require("./game-data.js");
const ENGINE = require("./combat-engine.js");
const OPT = require("./optimizer.js");

function runTests() {
  console.log("=== Per Regna Combat Simulator Tests ===");

  // 1. Wiki Rapid Fire benchmark: 1 Colossus vs 105 Fighters -> cleared in 3 rounds (~35/round)
  const rfBench = ENGINE.simulateBattle(
    { ships: { Colossus: 1 } },
    { ships: { Fighter: 105 } },
    { mode: "average", data: DATA, recordLog: true }
  );
  console.log(
    `[Test 1] 1 Colossus vs 105 Fighters: winner=${rfBench.winner}, rounds=${rfBench.roundsFought}, R1 kills=${rfBench.roundsLog[0].defShipLosses.Fighter}`
  );
  assert.strictEqual(rfBench.winner, "attacker");
  assert.strictEqual(rfBench.roundsFought, 3);
  assert.strictEqual(rfBench.roundsLog[0].defShipLosses.Fighter, 35);

  // 2. Overkill is wasted: 1 Battleship (3500 atk, no RF vs Fighter) vs 5 Fighters -> 1 kill per round
  const overkillTest = ENGINE.simulateBattle(
    { ships: { Battleship: 1 } },
    { ships: { Fighter: 5 } },
    { mode: "average", data: DATA, recordLog: true }
  );
  console.log(
    `[Test 2] 1 Battleship vs 5 Fighters (overkill wasted): R1 kills=${overkillTest.roundsLog[0].defShipLosses.Fighter}, rounds=${overkillTest.roundsFought}`
  );
  assert.strictEqual(overkillTest.roundsLog[0].defShipLosses.Fighter, 1);

  // 3. Scout report text parser
  const sampleText = `
    Heavy Cruiser: 12
    Cruiser x 8
    150 Kamikaze
    Fighter 40
    Small Shield Dome: 2
    Rocket Turret - 30
  `;
  const parsed = OPT.parseScoutReportText(sampleText, DATA);
  console.log("[Test 3] Parsed scout report:", parsed);
  assert.strictEqual(parsed.ships["Heavy Cruiser"], 12);
  assert.strictEqual(parsed.ships["Cruiser"], 8);
  assert.strictEqual(parsed.ships["Kamikaze"], 150);
  assert.strictEqual(parsed.ships["Fighter"], 40);
  assert.strictEqual(parsed.defenses["Small Shield Dome"], 2);
  assert.strictEqual(parsed.defenses["Rocket Turret"], 30);

  // 4. Optimizer (100% Win Rate, Realm 1-2 unlocked)
  const defender = {
    ships: { Kamikaze: 150, Fighter: 40, Battleship: 5 },
    defenses: { "Rocket Turret": 30, "Small Shield Dome": 1 },
  };
  const r12Ships = DATA.ships.filter((s) => s.realm <= 2 && s.attack > 0).map((s) => s.name);

  const t0 = Date.now();
  const winRes = OPT.findMinimumFleet(defender, r12Ships, {}, {
    goal: "win100",
    metric: "weighted_cost",
    includeMixed: true,
    verifyTrials: 40,
    data: DATA,
    engine: ENGINE,
  });
  const dtWin = Date.now() - t0;
  assert.strictEqual(winRes.ok, true);
  console.log(`[Test 4] Min 100% Win Fleet (${dtWin}ms):`, winRes.best.fleet, "weightedCost=", Math.round(winRes.best.costInfo.weightedTotal));
  console.log(
    "   Single-ship alternatives:",
    winRes.singleSolutions.slice(0, 4).map((s) => `${Object.values(s.fleet)[0]} ${s.label} (${Math.round(s.costInfo.weightedTotal)})`).join(" | ")
  );

  // Verify 100/100 independent Monte Carlo trials on the winning fleet
  const indep = ENGINE.evaluateFleet(
    { ships: winRes.best.fleet },
    defender,
    { trials: 100, goal: "win100", data: DATA }
  );
  console.log(`   Independent 100-trial check: winRate=${(indep.winRate * 100).toFixed(1)}%`);
  assert.strictEqual(indep.winRate, 1);

  // 5. Optimizer (Flawless / 0 Losses, Realm 1-2 unlocked)
  const t1 = Date.now();
  const flawRes = OPT.findMinimumFleet(defender, r12Ships, {}, {
    goal: "flawless",
    metric: "weighted_cost",
    includeMixed: true,
    verifyTrials: 40,
    data: DATA,
    engine: ENGINE,
  });
  const dtFlaw = Date.now() - t1;
  assert.strictEqual(flawRes.ok, true);
  console.log(`[Test 5] Min Flawless Fleet (${dtFlaw}ms):`, flawRes.best.fleet, "weightedCost=", Math.round(flawRes.best.costInfo.weightedTotal));

  const indepFlaw = ENGINE.evaluateFleet(
    { ships: flawRes.best.fleet },
    defender,
    { trials: 100, goal: "flawless", data: DATA }
  );
  console.log(`   Independent 100-trial flawless check: flawlessRate=${(indepFlaw.flawlessRate * 100).toFixed(1)}%`);
  assert.strictEqual(indepFlaw.flawlessRate, 1);

  // 6. Real in-game multiline scout report format with k-suffixes & Protected Ships skip
  const realReport = `
Defenses
Laser Turret:
16.4k
Flak Cannon:
16.4k
Ion Turret:
21.9k
Heavy Laser:
16.4k
Missile Battery:
16.4k
Plasma Cannon:
16.4k
Railgun Tower:
5.5k
Large Shield Dome:
1.7k
Protected Ships
Battleship:
5k
Unprotected Ships
Cruiser:
76k
Destroyer:
60.8k
Freighter:
30.4k
Dreadnought:
60.8k
Heavy Cruiser:
30.4k
Advanced Recycler:
15.2k
  `;
  const realParsed = OPT.parseScoutReportText(realReport, DATA);
  console.log("[Test 6] Real in-game scout report parsed:", realParsed);
  assert.strictEqual(realParsed.matchedCount, 14);
  assert.strictEqual(realParsed.skippedProtected, 1);
  assert.strictEqual(realParsed.defenses["Laser Turret"], 16400);
  assert.strictEqual(realParsed.defenses["Ion Turret"], 21900);
  assert.strictEqual(realParsed.defenses["Railgun Tower"], 5500);
  assert.strictEqual(realParsed.defenses["Large Shield Dome"], 1700);
  assert.strictEqual(realParsed.ships["Cruiser"], 76000);
  assert.strictEqual(realParsed.ships["Destroyer"], 60800);
  assert.strictEqual(realParsed.ships["Dreadnought"], 60800);
  assert.strictEqual(realParsed.ships["Heavy Cruiser"], 30400);
  assert.strictEqual(realParsed.ships["Advanced Recycler"], 15200);
  assert.strictEqual(realParsed.ships["Battleship"], undefined);

  // Also test optimizer on this large Realm 3 target with Realm 1-3 unlocked
  const r123Ships = DATA.ships.filter((s) => s.realm <= 3 && s.attack > 0).map((s) => s.name);
  const t2 = Date.now();
  const realSol = OPT.findMinimumFleet(
    { ships: realParsed.ships, defenses: realParsed.defenses },
    r123Ships,
    {},
    { goal: "win100", metric: "weighted_cost", includeMixed: true, verifyTrials: 40, data: DATA, engine: ENGINE }
  );
  console.log(`[Test 6b] Real Report Min Fleet (${Date.now() - t2}ms):`, realSol.best.fleet, "weightedCost=", Math.round(realSol.best.costInfo.weightedTotal));
  assert.strictEqual(realSol.ok, true);

  // 7. Owned ships taken into account — Case A: owned fleet already sufficient -> trims to minimum subset
  const ownedSufficient = OPT.findMinimumFleet(
    defender,
    r12Ships,
    {},
    {
      goal: "win100",
      metric: "weighted_cost",
      ownedShips: { Corvette: 100, Battleship: 50 },
      verifyTrials: 20,
      data: DATA,
      engine: ENGINE,
    }
  );
  console.log("[Test 7a] Owned sufficient -> trimmed subset:", ownedSufficient.best.fleet, "status:", ownedSufficient.ownedStatus);
  assert.strictEqual(ownedSufficient.ok, true);
  assert.strictEqual(ownedSufficient.ownedStatus, "sufficient");
  assert.strictEqual(Object.keys(ownedSufficient.best.additional).length, 0);

  // 7b. Owned ships taken into account — Case B: owned fleet insufficient -> minimum additional ships to build
  const ownedPartial = OPT.findMinimumFleet(
    defender,
    r12Ships,
    {},
    {
      goal: "win100",
      metric: "weighted_cost",
      ownedShips: { Corvette: 25 },
      verifyTrials: 20,
      data: DATA,
      engine: ENGINE,
    }
  );
  console.log(
    "[Test 7b] Owned partial (25 Corvette) -> additional to build:",
    ownedPartial.best.additional,
    "total:",
    ownedPartial.best.fleet
  );
  assert.strictEqual(ownedPartial.ok, true);
  assert.strictEqual(ownedPartial.ownedStatus, "needs_more");
  assert.strictEqual(ownedPartial.best.ownedUsed.Corvette, 25);
  assert.ok(ownedPartial.best.additionalCostInfo.weightedTotal < winRes.best.costInfo.weightedTotal);

  // 8. Enemy battle research parsing (multiline, Lv./Lvl prefixes, longest-name-first)
  const techReport = `
Battle Research
Weapon Systems:
18
Advanced Weapon Systems:
Lv. 12
Shield Technology: Lvl 20
Defense Engineering 15
Capital Ship Doctrine:
Level 9
  `;
  const techParsed = OPT.parseScoutReportText(techReport, DATA);
  console.log("[Test 8] Parsed enemy research:", techParsed.tech);
  assert.strictEqual(techParsed.tech["Weapon Systems"], 18);
  assert.strictEqual(techParsed.tech["Advanced Weapon Systems"], 12);
  assert.strictEqual(techParsed.tech["Shield Technology"], 20);
  assert.strictEqual(techParsed.tech["Defense Engineering"], 15);
  assert.strictEqual(techParsed.tech["Capital Ship Doctrine"], 9);

  console.log("\nALL TESTS PASSED!");
}

runTests();
