/**
 * City detail pull — SafetyAndCrime.com
 * -------------------------------------
 * Pulls the full offense breakdown (homicide, rape, robbery, aggravated assault,
 * burglary, larceny-theft, motor vehicle theft, arson, plus violent and property
 * totals) for the next batch of big cities, so they can get full city pages.
 *
 * It writes to its OWN file, city-detail.json, in the repo root. It never touches
 * fbi-crime-data.json, so it cannot break anything on the site.
 *
 * HOW TO RUN (from the repo root):
 *   node scripts/pull-city-detail.js
 *
 * It makes about 200 API calls and takes roughly 2 to 4 minutes. The API key comes
 * from scripts/fbi-key.txt (or the FBI_API_KEY environment variable), same as
 * pull-fbi-data.js. The key is never written to the output file.
 *
 * After it finishes it prints a check: the violent and property totals it just
 * pulled should match what is already in fbi-crime-data.json. Any mismatch is
 * listed so we can see it before building pages.
 */

const fs = require("fs");
const path = require("path");
const REPO_ROOT = path.join(__dirname, "..");
const OUT = path.join(REPO_ROOT, "city-detail.json");
const MAIN_DATA = path.join(REPO_ROOT, "fbi-crime-data.json");

// Reuse the parsing code from the main pull script (it only runs main() when executed directly).
const core = require("./pull-fbi-data.js");

function loadKey() {
  if (process.env.FBI_API_KEY) return process.env.FBI_API_KEY.trim();
  try {
    const k = fs.readFileSync(path.join(__dirname, "fbi-key.txt"), "utf8").trim();
    if (k) return k;
  } catch (e) { /* fall through */ }
  return null;
}
const API_KEY = loadKey();
const BASE = "https://api.usa.gov/crime/fbi/cde/summarized/agency";

// Group 1 = the ten cities planned for new pages. Group 2 = the next batch, pulled now so it is ready.
const CITIES = [
  { group: 1, city: "Austin", state: "TX", ori: "TX2270100" },
  { group: 1, city: "Fort Worth", state: "TX", ori: "TX2201200" },
  { group: 1, city: "Jacksonville", state: "FL", ori: "FL0160000" },
  { group: 1, city: "Columbus", state: "OH", ori: "OHCOP0000" },
  { group: 1, city: "Charlotte", state: "NC", ori: "NC0600100" },
  { group: 1, city: "Seattle", state: "WA", ori: "WASPD0000" },
  { group: 1, city: "Denver", state: "CO", ori: "CODPD0000" },
  { group: 1, city: "Nashville", state: "TN", ori: "TN0190100" },
  { group: 1, city: "Boston", state: "MA", ori: "MA0130100" },
  { group: 1, city: "Detroit", state: "MI", ori: "MI8234900" },
  { group: 2, city: "Las Vegas", state: "NV", ori: "NV0020100" },
  { group: 2, city: "Oklahoma City", state: "OK", ori: "OK0550600" },
  { group: 2, city: "El Paso", state: "TX", ori: "TX0710200" },
  { group: 2, city: "Louisville", state: "KY", ori: "KY0568000" },
  { group: 2, city: "Portland", state: "OR", ori: "OR0260200" },
  { group: 2, city: "Memphis", state: "TN", ori: "TNMPD0000" },
  { group: 2, city: "Baltimore", state: "MD", ori: "MDBPD0000" },
  { group: 2, city: "Milwaukee", state: "WI", ori: "WIMPD0000" },
  { group: 2, city: "Albuquerque", state: "NM", ori: "NM0010100" },
  { group: 2, city: "Tucson", state: "AZ", ori: "AZ0100300" },
];

// V first: it decides the "last month with real data" for every other offense.
const CODES = [
  ["V", "violent_crime"], ["P", "property_crime"], ["HOM", "homicide"], ["RPE", "rape"],
  ["ROB", "robbery"], ["ASS", "aggravated_assault"], ["BUR", "burglary"],
  ["LAR", "larceny_theft"], ["MVT", "motor_vehicle_theft"], ["ARS", "arson"],
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function range() {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  return { from: `${mm}-${now.getFullYear() - 6}`, to: `${mm}-${now.getFullYear()}` };
}

async function fetchOffense(ori, code, r) {
  const url = `${BASE}/${ori}/${code}?from=${r.from}&to=${r.to}&API_KEY=${API_KEY}`;
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await sleep(500);
      const res = await fetch(url);
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
      if (res.status === 429) await sleep(60000 * attempt);
      else if (res.status < 500) throw lastErr;
      else await sleep(2000 * attempt);
    } catch (err) {
      lastErr = err;
      if (/^HTTP 4(?!29)/.test(err.message)) throw err;
      await sleep(2000 * attempt);
    }
  }
  throw lastErr;
}

async function pullCity(c, r) {
  const out = {
    city: c.city, state: c.state, ori: c.ori, group: c.group,
    agency_name: null, data_through: null, population: null, coverage_pct: null,
    offenses: {}, pulled_at: new Date().toISOString(),
  };
  let labels = null, through = null;
  for (const [code, label] of CODES) {
    try {
      const json = await fetchOffense(c.ori, code, r);
      if (!labels) {
        labels = core.findLabels(json);
        if (!labels.agency) { console.log(`  ${c.city}: no agency data in response`); break; }
        out.agency_name = labels.agency;
      }
      if (!through) {
        through = core.findDataThrough(json.offenses.actuals[`${labels.agency} Offenses`] ?? {}, core.settledCutoff());
        if (!through) { console.log(`  ${c.city}: no months with data`); break; }
        out.data_through = through;
        Object.assign(out, core.extractPopulation(json, labels, through));
      }
      out.offenses[label] = core.summarize(json, labels, through);
    } catch (err) {
      console.log(`  ${c.city} ${label}: error - ${err.message}`);
    }
  }
  return out;
}

async function main() {
  if (!API_KEY) {
    console.error("\nNo API key found. Put it in scripts/fbi-key.txt (just the key) or set FBI_API_KEY.\n");
    process.exit(1);
  }
  const r = range();
  console.log(`Pulling ${CITIES.length} cities x ${CODES.length} offenses (about 2 to 4 minutes)...`);
  let main = {};
  try { main = JSON.parse(fs.readFileSync(MAIN_DATA, "utf8")); } catch (e) { /* no main file to compare */ }

  const result = {};
  const problems = [];
  const mismatches = [];
  for (const c of CITIES) {
    const rec = await pullCity(c, r);
    const missing = CODES.filter(([, l]) => !rec.offenses[l]).map(([, l]) => l);
    if (!rec.data_through || !rec.population || missing.length) {
      problems.push(`${c.city}, ${c.state}: ${!rec.data_through ? "no data" : !rec.population ? "no population" : "missing " + missing.join(", ")}`);
      console.log(`  FAILED  ${c.city}`);
      continue;
    }
    result[c.ori] = rec;
    const old = main[c.ori];
    let note = "";
    if (old) {
      for (const l of ["violent_crime", "property_crime"]) {
        const a = rec.offenses[l]?.ttm_count, b = old.offenses?.[l]?.ttm_count;
        if (a !== b || rec.data_through !== old.data_through) mismatches.push(`${c.city} ${l}: new ${a} (through ${rec.data_through}) vs file ${b} (through ${old.data_through})`);
      }
    }
    console.log(`  ok  ${c.city}, ${c.state}  through ${rec.data_through}  population ${rec.population}`);
  }

  fs.writeFileSync(OUT, JSON.stringify(result));
  console.log(`\nSaved ${Object.keys(result).length} of ${CITIES.length} cities to ${OUT}`);
  if (problems.length) console.log("\nProblems:\n  " + problems.join("\n  "));
  if (mismatches.length) console.log("\nDiffers from fbi-crime-data.json (check before building pages):\n  " + mismatches.join("\n  "));
  else console.log("\nCheck passed: violent and property totals match fbi-crime-data.json for every city pulled.");
}

main().catch((e) => { console.error(e); process.exit(1); });
