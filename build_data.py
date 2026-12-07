#!/usr/bin/env python3
"""
Builds combat-simulator/game-data.js from perregna-wiki/data/parsed/game_data.min.json
so the standalone HTML/JS combat simulator works directly via file:// with zero server needed.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT.parent / "perregna-wiki" / "data" / "parsed" / "game_data.min.json"
DST = ROOT / "game-data.js"

# Resource value weights from Per Regna wiki (Alliance Power / economy scaling)
RESOURCE_WEIGHTS = {
    "steel": 1.0,
    "quartz": 1.5,
    "gas": 2.0,
    "silicium": 3.0,
    "iridium": 3.5,
    "elerium": 4.0,
}

COMBAT_RESEARCH_NAMES = [
    "Weapon Systems",
    "Shield Technology",
    "Defense Engineering",
    "Kinetic Warfare",
    "Energy Weapons",
    "Fleet Preservation",
    "Advanced Fortifications",
    "Siege Resistance",
    "Advanced Weapon Systems",
    "Capital Ship Doctrine",
    "Formation Tactics",
    "Defensive Warfare",
    "Shield Matrix",
    "Stronghold Doctrine",
    "Orbital Supremacy",
    "Sustained Suppression",
    "Titan Engineering",
    "Guardian Supremacy",
    "Planetary Bastion",
    "Shield Dome Doctrine",
]


def main() -> None:
    raw = json.loads(SRC.read_text(encoding="utf-8"))
    combat_research = [
        r for r in raw["research"] if r["name"] in COMBAT_RESEARCH_NAMES
    ]
    buildings = [
        {
            "name": b["name"],
            "realm": b.get("realm", 1),
            "category": b.get("category", "Infrastructure"),
            "placement": b.get("placement", "Planet"),
            "cost": b.get("cost", {}),
            "cost_multiplier": b.get("cost_multiplier", 1.5),
            "build_time_s": b.get("build_time_s", 0),
            "build_time_multiplier": b.get("build_time_multiplier", 1.5),
        }
        for b in raw.get("buildings", [])
    ]
    buildings.sort(key=lambda b: (b["realm"], b["category"], b["name"]))

    payload = {
        "synced_at": raw.get("synced_at", ""),
        "resource_weights": RESOURCE_WEIGHTS,
        "ships": raw["ships"],
        "defenses": raw["defenses"],
        "buildings": buildings,
        "combat_research": combat_research,
    }
    js = (
        "// Auto-generated from perregna-wiki/data/parsed/game_data.min.json\n"
        "// Re-run `python build_data.py` after updating the wiki.\n"
        "(function (root) {\n"
        "  const data = "
        + json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        + ";\n"
        "  if (typeof module !== 'undefined' && module.exports) {\n"
        "    module.exports = data;\n"
        "  } else {\n"
        "    root.PER_REGNA_DATA = data;\n"
        "  }\n"
        "})(typeof globalThis !== 'undefined' ? globalThis : window);\n"
    )
    DST.write_text(js, encoding="utf-8")
    print(
        f"Wrote {DST.name}: {len(payload['ships'])} ships, "
        f"{len(payload['defenses'])} defenses, "
        f"{len(payload['combat_research'])} combat research techs ({len(js):,} bytes)."
    )


if __name__ == "__main__":
    main()
