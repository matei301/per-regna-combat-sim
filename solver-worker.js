// Web Worker for Per Regna Combat Simulator — keeps the browser UI 100% responsive
// even on massive endgame / Realm 4 scout reports.
importScripts("game-data.js", "combat-engine.js", "optimizer.js");

self.onmessage = function (e) {
  const { id, action, payload } = e.data || {};
  try {
    if (action === "solve") {
      const res = self.PerRegnaOptimizer.findMinimumFleet(
        payload.defenderSpec,
        payload.allowedShips,
        payload.attackerTech,
        Object.assign({}, payload.options, {
          data: self.PER_REGNA_DATA,
          engine: self.PerRegnaCombat,
        })
      );
      self.postMessage({ id, ok: true, result: res });
    } else if (action === "sandbox") {
      const evalRes = self.PerRegnaCombat.evaluateFleet(
        payload.attackerSpec,
        payload.defenderSpec,
        { trials: 100, goal: "win100", data: self.PER_REGNA_DATA }
      );
      const worstLog = self.PerRegnaCombat.simulateBattle(
        payload.attackerSpec,
        payload.defenderSpec,
        { mode: "worstCase", data: self.PER_REGNA_DATA, recordLog: true }
      );
      const avgLog = self.PerRegnaCombat.simulateBattle(
        payload.attackerSpec,
        payload.defenderSpec,
        { mode: "average", data: self.PER_REGNA_DATA, recordLog: true }
      );
      self.postMessage({ id, ok: true, result: { evalRes, worstLog, avgLog } });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
