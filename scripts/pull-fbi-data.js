/**
 * FBI Crime Data Pull Script — SafetyAndCrime.com
 * ------------------------------------------------
 * Pulls real FBI UCR/NIBRS crime data for a list of agencies (police departments)
 * and saves it to one JSON file you commit to your repo and load statically from
 * script.js. This does NOT run live per visitor: you (or a GitHub Action) run it
 * periodically (monthly is plenty).
 *
 * REQUIREMENTS: Node.js 18+ (built-in fetch, no npm install).
 *
 * HOW TO RUN (from the repo root):
 *   node scripts/pull-fbi-data.js                 full run (everything in one go; now over 5 hours, so GitHub uses --big and --small as two jobs)
 *   node scripts/pull-fbi-data.js --marquee       just the 10 big cities (about 2 minutes)
 *   node scripts/pull-fbi-data.js --big           the 10 big cities + the ~770 other big cities (about 2.5 hours; merges)
 *   node scripts/pull-fbi-data.js --small         just the small-state agencies (about 2-3 hours; merges)
 *   node scripts/pull-fbi-data.js --limit 5       the 10 big cities + the first 5 other cities (test run)
 *
 * Two tiers of cities:
 *   Tier A: the 10 big cities. All 10 offense types.
 *   Tier B: every other city in scripts/city-agencies.json. Violent and property totals only.
 * The FBI key allows about 1,000 requests per hour, so a full run is paced to stay under that.
 *
 * Output (always in the repo root, wherever you run it from):
 *   fbi-crime-data.json   the cleaned numbers for the site
 *   fbi-raw-sample.json   one raw API response, for debugging (gitignored)
 *
 * If any agency comes back incomplete, the script stops with an error and leaves
 * the existing fbi-crime-data.json untouched.
 *
 * THE API KEY IS NOT STORED IN THIS FILE. Put it in scripts/fbi-key.txt (just the key,
 * one line, nothing else). That file is in .gitignore so it never goes to GitHub.
 * On GitHub Actions the key comes from the FBI_API_KEY secret instead.
 *
 * HOW THE NUMBERS ARE BUILT
 *   The API returns one row per month, and fills months the FBI hasn't published
 *   yet with zeros. So we first find the last month that really has data
 *   ("data_through"), then total the 12 months ending there (trailing 12 months,
 *   "ttm") and the 12 months before that, to get a year-over-year change.
 *   Rates are per 100,000 residents, calculated from the agency's own population.
 */

const fs = require("fs");
const nodePath = require("path");
const REPO_ROOT = nodePath.join(__dirname, "..");
const OUTPUT_FILE = nodePath.join(REPO_ROOT, "fbi-crime-data.json");
const RAW_SAMPLE_FILE = nodePath.join(REPO_ROOT, "fbi-raw-sample.json");

// Key lookup order: 1) FBI_API_KEY environment variable (used by GitHub Actions),
// 2) a local file scripts/fbi-key.txt containing just the key (listed in .gitignore, never committed)
let KEY_SOURCE = "none";
function loadKey() {
  if (process.env.FBI_API_KEY) { KEY_SOURCE = "environment variable / GitHub secret"; return process.env.FBI_API_KEY.trim(); }
  const path = require("path");
  for (const p of [path.join(__dirname, "fbi-key.txt"), path.join(process.cwd(), "scripts", "fbi-key.txt")]) {
    try {
      const k = fs.readFileSync(p, "utf8").trim();
      if (k) { KEY_SOURCE = "scripts/fbi-key.txt"; return k; }
    } catch (e) { /* try next */ }
  }
  return "PASTE_YOUR_REAL_KEY_HERE";
}
const API_KEY = loadKey(); // free key: https://api.data.gov/signup/
const BASE = "https://api.usa.gov/crime/fbi/cde/summarized/agency";

// Police departments report to the FBI late, so the newest months are only partly filled in.
// We stop this many months before today so every city is measured over the same settled window.
const LAG_MONTHS = 4;

// V must stay first: it decides the "last month with real data" for every offense.
const OFFENSES = ["V", "P", "HOM", "RPE", "ROB", "ASS", "BUR", "LAR", "MVT", "ARS"];

const OFFENSE_LABELS = {
  V: "violent_crime",
  P: "property_crime",
  HOM: "homicide",
  RPE: "rape",
  ROB: "robbery",
  ASS: "aggravated_assault",
  BUR: "burglary",
  LAR: "larceny_theft",
  MVT: "motor_vehicle_theft",
  ARS: "arson",
};

// ---- ADD YOUR AGENCIES HERE ----
// city: how you group ZIPs on your pages
// ori:  the agency's FBI ORI code (find via /cde/agency/byStateAbbr/{state})
const MARQUEE = [
  { city: "Houston", state: "TX", ori: "TXHPD0000" },
  { city: "New York", state: "NY", ori: "NY0303000" },
  { city: "Los Angeles", state: "CA", ori: "CA0194200" },
  { city: "Chicago", state: "IL", ori: "ILCPD0000" },
  { city: "Phoenix", state: "AZ", ori: "AZ0072300" },
  { city: "Philadelphia", state: "PA", ori: "PAPEP0000" },
  { city: "San Antonio", state: "TX", ori: "TXSPD0000" },
  { city: "San Diego", state: "CA", ori: "CA0371100" },
  { city: "Dallas", state: "TX", ori: "TXDPD0000" },
  { city: "San Jose", state: "CA", ori: "CA0431300" },
];

// Tier B: the matched list from scripts/find-city-oris.js
function loadTierB() {
  try {
    const rows = JSON.parse(fs.readFileSync(nodePath.join(__dirname, "city-agencies.json"), "utf8"));
    const have = new Set(MARQUEE.map((a) => a.ori));
    return rows.filter((r) => !have.has(r.ori)).map((r) => ({ city: r.city, state: r.state, ori: r.ori, tier: "B" }));
  } catch (e) {
    console.log("No scripts/city-agencies.json found, pulling the 10 big cities only.");
    return [];
  }
}

// Small-state agencies: curated by scripts/build-small-state-list.js from small-state-candidates.json.
// These use a lower population floor (SMALL_MIN_POPULATION) because the states are thin.
function loadSmall() {
  try {
    const rows = JSON.parse(fs.readFileSync(nodePath.join(__dirname, "small-state-agencies.json"), "utf8"));
    return rows.map((r) => ({ city: r.city, state: r.state, ori: r.ori, tier: "B", small: true }));
  } catch (e) {
    return [];
  }
}

const args = process.argv.slice(2);
const SMALL_ONLY = args.includes("--small");   // pull only the small-state agencies (fast; merges into the existing file)
const MARQUEE_ONLY = args.includes("--marquee");
const BIG_ONLY = args.includes("--big");       // 10 big cities + the other big-city list, NOT the small-state agencies (merges into the existing file)
const onlyIdx = args.indexOf("--only");       // --only ORI1,ORI2,...: check just these agencies and print why any are left out (merges into the existing file)
const ONLY = onlyIdx >= 0 ? new Set((args[onlyIdx + 1] || "").split(",").map((x) => x.trim()).filter(Boolean)) : null;
const limitIdx = args.indexOf("--limit");
const LIMIT = limitIdx >= 0 ? parseInt(args[limitIdx + 1], 10) : null;

let AGENCIES = MARQUEE.map((a) => ({ ...a, tier: "A" }));
if (ONLY) {
  const seenOnly = new Set();
  AGENCIES = loadTierB().concat(loadSmall()).filter((a) => ONLY.has(a.ori) && !seenOnly.has(a.ori) && seenOnly.add(a.ori));
} else if (SMALL_ONLY) {
  AGENCIES = loadSmall();
} else if (BIG_ONLY) {
  AGENCIES = AGENCIES.concat(loadTierB());
} else if (!MARQUEE_ONLY) {
  let b = loadTierB();
  const seen = new Set(AGENCIES.map((a) => a.ori).concat(b.map((a) => a.ori)));
  b = b.concat(loadSmall().filter((a) => !seen.has(a.ori)));
  if (LIMIT != null) b = b.slice(0, LIMIT);
  AGENCIES = AGENCIES.concat(b);
}
const PARTIAL_RUN = MARQUEE_ONLY || SMALL_ONLY || BIG_ONLY || ONLY != null || LIMIT != null; // a partial run merges into the old file, never replaces it

const TIER_B_OFFENSES = ["V", "P"];
const offensesFor = (agency) => (agency.tier === "B" ? TIER_B_OFFENSES : OFFENSES);

// Tier B quality filters: a city only goes on the site if its numbers are trustworthy.
const MIN_COVERAGE_PCT = 95;      // share of the population actually reporting
const MIN_POPULATION = 40000;
const SMALL_MIN_POPULATION = 5000;  // floor for the small-state agencies
const MAX_MONTHS_BEHIND = 6;      // data_through may be at most this far behind the settled cutoff (late reporters are shown with their own end month and catch up on later runs)
const MAX_TIER_B_FAIL_SHARE = 0.3;

// ---------- helpers ----------

// "MM-YYYY" -> sortable number (YYYYMM)
const monthNum = (k) => {
  const [m, y] = k.split("-").map(Number);
  return y * 100 + m;
};
const sortMonths = (keys) => [...keys].sort((a, b) => monthNum(a) - monthNum(b));

// Go forward/back n months from a "MM-YYYY" key, returns "MM-YYYY"
function shiftMonth(key, n) {
  const [m, y] = key.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${String(nm).padStart(2, "0")}-${ny}`;
}

// The 12 month keys ending at `end` (shifted back by monthsBack)
function windowKeys(end, monthsBack = 0) {
  const last = shiftMonth(end, -monthsBack);
  return Array.from({ length: 12 }, (_, i) => shiftMonth(last, -11 + i));
}

function sumKeys(obj, keys) {
  let total = 0;
  let missing = 0;
  for (const k of keys) {
    const v = obj?.[k];
    if (typeof v === "number") total += v;
    else missing++;
  }
  return { total, missing };
}

function getDateRange() {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  // 6 years back so we always have two full 12-month windows plus history
  return { from: `${mm}-${now.getFullYear() - 6}`, to: `${mm}-${now.getFullYear()}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keep under the key's ~1,000 requests/hour limit: space requests out when the run is big.
let nextSlot = 0;
let MIN_INTERVAL_MS = 300;
async function throttle() {
  const now = Date.now();
  const wait = Math.max(0, nextSlot - now);
  nextSlot = Math.max(now, nextSlot) + MIN_INTERVAL_MS;
  if (wait) await sleep(wait);
}
const round = (n, d = 2) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

// ---------- parsing ----------

// Find the agency / state labels inside one API response
function findLabels(json) {
  const actuals = json.offenses?.actuals ?? {};
  const rates = json.offenses?.rates ?? {};
  const agencyKey = Object.keys(actuals).find((k) => k.endsWith(" Offenses"));
  const agency = agencyKey?.replace(" Offenses", "");
  const stateKey = Object.keys(rates).find(
    (k) => k.endsWith(" Offenses") && k !== agencyKey && !k.startsWith("United States")
  );
  const state = stateKey?.replace(" Offenses", "") ?? null;
  return { agency, state };
}

// Last month with real data: the latest month at or before `maxMonth` where the agency
// reported a count > 0. (Months after maxMonth are too fresh to trust.)
function findDataThrough(actualsOffenses, maxMonth = null) {
  const months = sortMonths(Object.keys(actualsOffenses));
  for (let i = months.length - 1; i >= 0; i--) {
    if (maxMonth && monthNum(months[i]) > monthNum(maxMonth)) continue;
    if (actualsOffenses[months[i]] > 0) return months[i];
  }
  return null;
}

// "MM-YYYY" for the newest month we trust: LAG_MONTHS before today
function settledCutoff() {
  const now = new Date();
  const thisMonth = `${String(now.getMonth() + 1).padStart(2, "0")}-${now.getFullYear()}`;
  return shiftMonth(thisMonth, -LAG_MONTHS);
}

// Turn one offense response into clean numbers, using a fixed `through` month
function summarize(json, labels, through) {
  const actuals = json.offenses.actuals[`${labels.agency} Offenses`] ?? {};
  const clearances = json.offenses.actuals[`${labels.agency} Clearances`] ?? {};
  const stateRates = labels.state ? json.offenses.rates[`${labels.state} Offenses`] ?? {} : {};
  const usRates = json.offenses.rates["United States Offenses"] ?? {};
  const pop = json.populations?.population?.[labels.agency] ?? {};

  const ttmKeys = windowKeys(through, 0);
  const priorKeys = windowKeys(through, 12);

  const ttm = sumKeys(actuals, ttmKeys);
  const prior = sumKeys(actuals, priorKeys);
  const population = pop[through] ?? null;

  // Full calendar years that are completely published
  const years = {};
  const allYears = [...new Set(Object.keys(actuals).map((k) => Number(k.split("-")[1])))].sort();
  for (const y of allYears) {
    const keys = Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(2, "0")}-${y}`);
    if (keys.every((k) => monthNum(k) <= monthNum(through)) && keys.every((k) => typeof actuals[k] === "number")) {
      years[y] = sumKeys(actuals, keys).total;
    }
  }

  return {
    ttm_count: ttm.total,
    prior_ttm_count: prior.total,
    yoy_change_pct: prior.total > 0 ? round(((ttm.total - prior.total) / prior.total) * 100, 1) : null,
    ttm_rate_per_100k: population ? round((ttm.total / population) * 100000, 1) : null,
    state_ttm_rate_per_100k: round(sumKeys(stateRates, ttmKeys).total, 1),
    us_ttm_rate_per_100k: round(sumKeys(usRates, ttmKeys).total, 1),
    clearances_ttm: sumKeys(clearances, ttmKeys).total,
    full_years: years,
    months_missing_in_ttm: ttm.missing,
  };
}

function extractPopulation(json, labels, through) {
  const pop = json.populations?.population?.[labels.agency]?.[through] ?? null;
  const part = json.populations?.participated_population?.[labels.agency]?.[through] ?? null;
  return {
    population: pop,
    coverage_pct: pop && part ? round((part / pop) * 100, 1) : null,
  };
}

// ---------- pulling ----------

let rawSaved = false;

async function fetchOffense(ori, code, range) {
  const url = `${BASE}/${ori}/${code}?from=${range.from}&to=${range.to}&API_KEY=${API_KEY}`;
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let backoff = 2000 * attempt;
    try {
      await throttle();
      const res = await fetch(url);
      if (res.ok) return await res.json();
      let detail = "";
      try { detail = (await res.text()).replace(/\s+/g, " ").replace(API_KEY, "***").slice(0, 160); } catch (e) { /* ignore */ }
      lastErr = new Error(`HTTP ${res.status}${detail ? ": " + detail : ""}`);
      // Only retry rate limits and server errors; anything else won't fix itself
      if (res.status === 429) backoff = 60000 * attempt; // rate limited: wait a minute or more
      if (res.status !== 429 && res.status < 500) throw lastErr;
    } catch (err) {
      lastErr = err;
      if (/^HTTP 4(?!29)/.test(err.message)) throw err;
    }
    await sleep(backoff);
  }
  throw lastErr;
}

async function pullAgency(agency, range) {
  const log = agency.tier === "B" ? () => {} : console.log;
  log(`\nPulling data for ${agency.city} (${agency.ori})...`);
  const out = {
    city: agency.city,
    state: agency.state,
    ori: agency.ori,
    tier: agency.tier || "A",
    agency_name: null,
    data_through: null,
    population: null,
    coverage_pct: null,
    offenses: {},
    pulled_at: new Date().toISOString(),
  };

  let labels = null;
  let through = null;

  for (const code of offensesFor(agency)) {
    const label = OFFENSE_LABELS[code];
    try {
      const json = await fetchOffense(agency.ori, code, range);

      if (!rawSaved) {
        fs.writeFileSync(RAW_SAMPLE_FILE, JSON.stringify(json, null, 2));
        rawSaved = true;
      }

      if (!labels) {
        labels = findLabels(json);
        if (!labels.agency) {
          log("  Couldn't find agency data in the response. Check fbi-raw-sample.json.");
          break;
        }
        out.agency_name = labels.agency;
      }

      // Decide the cutoff month once, from violent crime (first offense in the list)
      if (!through) {
        through = findDataThrough(json.offenses.actuals[`${labels.agency} Offenses`] ?? {}, settledCutoff());
        if (!through) {
          log("  No months with data found for this agency.");
          break;
        }
        out.data_through = through;
        Object.assign(out, extractPopulation(json, labels, through));
        log(`  Latest month with real data: ${through}`);
        // Small-state agencies: skip the second call when the agency is below the population floor.
        if (agency.small && out.population != null && out.population < SMALL_MIN_POPULATION) {
          out.skipped_small = true;
          break;
        }
      }

      const s = summarize(json, labels, through);
      out.offenses[label] = s;
      log(
        `  ${label}: ${s.ttm_count} in last 12 months (${s.ttm_rate_per_100k}/100k, ` +
          `${s.yoy_change_pct ?? "n/a"}% vs prior yr, state ${s.state_ttm_rate_per_100k}, US ${s.us_ttm_rate_per_100k})`
      );
    } catch (err) {
      log(`  ${label}: error - ${err.message}`);
    }
  }
  return out;
}

async function main() {
  if (API_KEY === "PASTE_YOUR_REAL_KEY_HERE") {
    console.error("\nNo API key found. Create scripts/fbi-key.txt containing just your key (or set FBI_API_KEY).\n");
    process.exit(1);
  }
  console.log(`API key loaded from ${KEY_SOURCE}, ${API_KEY.length} characters (a normal api.data.gov key is 40)`);
  const range = getDateRange();
  const cutoff = settledCutoff();
  const callsPlanned = AGENCIES.reduce((n, a) => n + offensesFor(a).length, 0);
  if (callsPlanned > 850) MIN_INTERVAL_MS = 3800; // stay under ~1,000 requests/hour
  const etaMin = Math.round((callsPlanned * MIN_INTERVAL_MS) / 60000);
  console.log(`Date range: ${range.from} to ${range.to}`);
  console.log(`Agencies to pull: ${AGENCIES.length} (${callsPlanned} API calls, roughly ${etaMin} minutes)`);
  console.log(`Settled-data cutoff: ${cutoff} (${LAG_MONTHS} months back)`);

  // Keep the previous file around so a bad run can never replace good data with a broken file.
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(OUTPUT_FILE, "utf8")); } catch (e) { /* first run */ }

  const output = PARTIAL_RUN ? { ...previous } : {};
  const problemsA = [];
  const problemsB = [];
  const excludedB = [];
  let doneB = 0;
  const monthsBehind = (through) => monthNum(cutoff) - monthNum(through);

  for (const agency of AGENCIES) {
    const rec = await pullAgency(agency, range);
    const wanted = offensesFor(agency).map((c) => OFFENSE_LABELS[c]);
    const missing = wanted.filter((l) => !rec.offenses[l]);
    const broken = !rec.data_through || !rec.population || missing.length;
    const reason = !rec.data_through ? "no data" : missing.length ? "missing " + missing.join(", ") : "no population";

    if (agency.tier === "B") {
      doneB++;
      if (doneB % 25 === 0) console.log(`  ...${doneB} other cities done`);
      if (agency.small && (rec.skipped_small || !rec.data_through || !rec.population)) {
        // Too small, or reports nothing usable: leave out (not a failure).
        excludedB.push(`${agency.city}, ${agency.state}: ${rec.skipped_small ? `population ${rec.population}` : "no usable data"}`);
        delete output[agency.ori];
        continue;
      }
      if (broken) {
        problemsB.push(`${agency.city}, ${agency.state}: ${reason}`);
        if (previous[agency.ori]) output[agency.ori] = { ...previous[agency.ori], stale: true };
        continue;
      }
      // quality filters: leave out anything we can't stand behind
      const v = rec.offenses.violent_crime, p = rec.offenses.property_crime;
      const why =
        rec.coverage_pct == null || rec.coverage_pct < MIN_COVERAGE_PCT ? `coverage ${rec.coverage_pct}%` :
        rec.population < (agency.small ? SMALL_MIN_POPULATION : MIN_POPULATION) ? `population ${rec.population}` :
        monthsBehind(rec.data_through) > MAX_MONTHS_BEHIND ? `data only through ${rec.data_through}` :
        (v.months_missing_in_ttm || p.months_missing_in_ttm) ? "months missing in the 12-month window" :
        null;
      if (why) {
        excludedB.push(`${agency.city}, ${agency.state}: ${why}`);
        delete output[agency.ori];
        continue;
      }
      output[agency.ori] = rec;
    } else if (broken) {
      problemsA.push(`${agency.city}: ${reason}`);
      if (previous[agency.ori]) output[agency.ori] = { ...previous[agency.ori], stale: true };
    } else {
      output[agency.ori] = rec;
    }
  }

  const tierB = AGENCIES.filter((a) => a.tier === "B").length;
  console.log(`\nOther cities: ${tierB - problemsB.length - excludedB.length} kept, ${excludedB.length} left out by quality filters, ${problemsB.length} failed`);
  if (excludedB.length) console.log("Left out:\n  " + excludedB.join("\n  "));
  if (problemsB.length) console.log("Failed (kept the previous record if there was one):\n  " + problemsB.join("\n  "));

  const tooManyB = tierB > 0 && problemsB.length / tierB > MAX_TIER_B_FAIL_SHARE;
  if (problemsA.length || tooManyB) {
    if (problemsA.length) console.error(`\nProblems with big-city agencies:\n  ${problemsA.join("\n  ")}`);
    if (tooManyB) console.error(`\nMore than ${MAX_TIER_B_FAIL_SHARE * 100}% of the other cities failed.`);
    console.error("\nNOT overwriting fbi-crime-data.json. Fix the problem and rerun.\n");
    process.exit(1);
  }

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(output));
  console.log(`\nDone. Saved to ${OUTPUT_FILE} (${Object.keys(output).length} agencies)`);
}

// Lets us test the parsing on a saved response without calling the API
module.exports = { findLabels, findDataThrough, settledCutoff, summarize, extractPopulation, AGENCIES };

if (require.main === module) main();