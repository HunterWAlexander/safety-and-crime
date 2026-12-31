// scripts/pull-city-open-data.js
//
// Pulls each city's OWN published police data for cities where the FBI feed has no usable
// numbers (San Francisco, Oakland, Indianapolis), and writes city-open-data.json.
// No API key needed. Same 12-month window as the FBI pull (ends 4 months before today),
// plus the 12 months before that for the year-over-year change.
//
// Run from the repo root:   node scripts/pull-city-open-data.js
// Options:                  --only san-francisco,oakland     (pull just these; others keep their old record)
//
// IMPORTANT: these counts follow each city's own record system. They are NOT the FBI's
// definitions, so the site shows them without a Safety Score or ranking (like Chicago).

const fs = require("fs");
const nodePath = require("path");

const OUTPUT_FILE = nodePath.join(__dirname, "..", "city-open-data.json");
const LAG_MONTHS = 4;

// ---------- the 12-month windows ----------
const pad = (n) => String(n).padStart(2, "0");
const monthStart = (y, m0) => { const d = new Date(Date.UTC(y, m0, 1)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`; };
function windows(now = new Date()) {
  // last settled month = current month minus LAG_MONTHS
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - LAG_MONTHS, 1));
  const y = end.getUTCFullYear(), m = end.getUTCMonth();
  const cur = { from: monthStart(y, m - 11), toExcl: monthStart(y, m + 1) };
  const prior = { from: monthStart(y, m - 23), toExcl: monthStart(y, m - 11) };
  cur.label = `${pad(m + 1)}-${y}`;
  return { cur, prior, through: `${pad(m + 1)}-${y}` };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, tries = 5) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      const text = await res.text();
      if (res.ok) {
        const j = JSON.parse(text);
        if (j && j.error) throw new Error("API error: " + JSON.stringify(j.error).slice(0, 200));
        return j;
      }
      last = new Error(`HTTP ${res.status}: ${text.replace(/\s+/g, " ").slice(0, 160)}`);
      if (res.status !== 428 && res.status !== 429 && res.status < 500) throw last;
    } catch (e) {
      last = e;
      if (/^HTTP 4(?!28|29)/.test(e.message) || /^API error/.test(e.message)) throw e;
    }
    await sleep(2000 * i);
  }
  throw last;
}
const soda = (base, id, params) => `${base}/resource/${id}.json?` + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

const VIOLENT = ["homicide", "rape", "robbery", "aggravated_assault"];
const PROPERTY = ["burglary", "larceny_theft", "motor_vehicle_theft", "arson"];
const ALL = VIOLENT.concat(PROPERTY);
const emptyCounts = () => Object.fromEntries(ALL.map((k) => [k, 0]));

// ---------- San Francisco (Socrata, SFPD incident reports 2018 to present) ----------
// One incident can have several rows (initial report, supplements, several offenses), so we count
// DISTINCT incident ids per category across all report types. Counting only initial reports misses
// incidents whose category (for example Homicide) first appears in a follow-up report.
function classifySF(cat, sub) {
  if (cat === "Homicide" && sub === "Homicide") return "homicide";
  if (cat === "Rape") return "rape";
  if (cat === "Robbery") return "robbery";
  if (cat === "Assault" && sub === "Aggravated Assault") return "aggravated_assault";
  if (cat === "Burglary") return "burglary";
  if (cat === "Larceny Theft") return "larceny_theft";
  if (cat === "Motor Vehicle Theft") return "motor_vehicle_theft";
  if (cat === "Arson") return "arson";
  return null;
}
async function pullSF(w) {
  const base = "https://data.sfgov.org", id = "wg3w-h783";
  const one = async (win) => {
    const rows = await getJson(soda(base, id, {
      $select: "incident_category,incident_subcategory,count(distinct incident_id) as n",
      $where: `incident_date >= '${win.from}T00:00:00' AND incident_date < '${win.toExcl}T00:00:00'`,
      $group: "incident_category,incident_subcategory",
      $limit: 5000,
    }));
    const c = emptyCounts();
    for (const r of rows) { const k = classifySF(r.incident_category, r.incident_subcategory); if (k) c[k] += Number(r.n); }
    return c;
  };
  const cur = await one(w.cur); await sleep(1500);
  const prior = await one(w.prior);
  return {
    cur, prior,
    population: 873965,
    source: "San Francisco Police Department incident reports (DataSF)",
    source_url: "https://data.sfgov.org/d/wg3w-h783",
    police_dept: "San Francisco Police Department",
    notes: [
      "Counts distinct incidents by category across all of an incident's reports. An incident with several offenses counts once in each category.",
      "SFPD says this dataset is not its official count of crime. Rape counts look low next to the FBI's broader definition.",
      "Aggravated assault only (simple assault excluded). Homicide excludes manslaughter.",
    ],
  };
}

// ---------- Oakland (Socrata, CrimeWatch) ----------
// The 'crimetype' column is unreliable on its own (its HOMICIDE type is mostly unexplained deaths,
// its FELONY ASSAULT type is mostly shots-fired reports), so offenses are classified from the
// description text. Cases are counted once per offense description.
const OAK_TYPES = ["HOMICIDE", "FORCIBLE RAPE", "ROBBERY", "FELONY ASSAULT", "DOMESTIC VIOLENCE", "ARSON", "STOLEN VEHICLE", "PETTY THEFT", "GRAND THEFT", "BURG - AUTO", "BURG - RESIDENTIAL", "BURG - COMMERCIAL", "BURG - OTHER"];
const OAK_NOT_PROPERTY = /ROBBERY|CARJACK|ASSAULT|BATTERY|FORCE\/ADW|MURDER|RAPE|THREAT|FIREARM|WEAPON/;
function classifyOakland(crimetype, description) {
  const C = String(crimetype || "").toUpperCase().trim();
  const D = String(description || "").toUpperCase().trim();
  if (C === "HOMICIDE" && /^(MURDER|VOLUNTARY MANSLAUGHTER|MANSLAUGHTER)/.test(D)) return "homicide";
  if (C === "FORCIBLE RAPE" && /(RAPE|SODOMY|SEXUAL PENETRATION)/.test(D)) return "rape";
  if (/^(ATTEMPTED )?ROBBERY/.test(D) || /CARJACKING/.test(D)) return "robbery";
  if (/^(ASSAULT WITH (A )?(FIREARM|DEADLY|CAUSTIC)|ASLT W\/FIREARM|FORCE\/ADW|BATTERY W\/SERIOUS|ADW )/.test(D)) return "aggravated_assault";
  if (C.startsWith("BURG - ") && !OAK_NOT_PROPERTY.test(D)) return "burglary";
  if (C === "STOLEN VEHICLE" && /^(VEHICLE THEFT|ATTEMPT VEHICLE THEFT)/.test(D)) return "motor_vehicle_theft";
  if ((C === "PETTY THEFT" || C === "GRAND THEFT") && !OAK_NOT_PROPERTY.test(D)) return "larceny_theft";
  if (C === "ARSON" && /(ARSON|MAL SET|FIRE)/.test(D) && !/VANDAL|THREAT/.test(D)) return "arson";
  return null;
}
async function pullOakland(w, audit) {
  const base = "https://data.oaklandca.gov", id = "ppgh-7dqv";
  const list = OAK_TYPES.map((t) => `'${t}'`).join(",");
  const one = async (win, keepAudit) => {
    const rows = await getJson(soda(base, id, {
      $select: "crimetype,description,count(distinct casenumber) as n",
      $where: `datetime >= '${win.from}T00:00:00' AND datetime < '${win.toExcl}T00:00:00' AND crimetype in(${list})`,
      $group: "crimetype,description",
      $limit: 50000,
    }));
    const c = emptyCounts();
    const mapped = {}, unmapped = [];
    for (const r of rows) {
      const k = classifyOakland(r.crimetype, r.description);
      const n = Number(r.n);
      if (k) { c[k] += n; (mapped[k] = mapped[k] || []).push([r.description, n]); }
      else unmapped.push([`${r.crimetype} / ${r.description}`, n]);
    }
    if (keepAudit) {
      audit.push("Oakland, mapped (top descriptions per category):");
      for (const k of ALL) {
        const m = (mapped[k] || []).sort((a, b) => b[1] - a[1]).slice(0, 8);
        audit.push(`  ${k} = ${c[k]}: ` + m.map(([d, n]) => `${d}=${n}`).join("; "));
      }
      audit.push("Oakland, NOT counted (top 20 by size):");
      audit.push("  " + unmapped.sort((a, b) => b[1] - a[1]).slice(0, 20).map(([d, n]) => `${d}=${n}`).join("; "));
    }
    return c;
  };
  const cur = await one(w.cur, true); await sleep(1500);
  const prior = await one(w.prior, false);
  return {
    cur, prior,
    population: 440646,
    source: "Oakland Police Department CrimeWatch data (City of Oakland open data)",
    source_url: "https://data.oaklandca.gov/Public-Safety/CrimeWatch-Data/ppgh-7dqv",
    police_dept: "Oakland Police Department",
    notes: [
      "Oakland's data labels offenses with a broad crime type that does not always match the offense listed, so we classify each record from its offense description.",
      "Counts are cases by offense. Shots-fired reports without an injured victim and domestic-violence battery are not counted as aggravated assault.",
      "OPD describes its published crime data as unaudited, so treat the totals as approximate.",
    ],
  };
}

// ---------- Indianapolis (ArcGIS, IMPD public incidents; NIBRS classes) ----------
// The public layer has no rape or other sex-offense records, so violent crime is understated.
const INDY_MAP = {
  N09A: "homicide", N13A: "aggravated_assault", N120: "robbery",
  N220: "burglary",
  N23A: "larceny_theft", N23B: "larceny_theft", N23C: "larceny_theft", N23D: "larceny_theft",
  N23E: "larceny_theft", N23F: "larceny_theft", N23G: "larceny_theft", N23H: "larceny_theft",
  N240: "motor_vehicle_theft", N200: "arson",
};
async function pullIndy(w) {
  const layer = "https://gis.indy.gov/server/rest/services/IMPD/IMPD_Public_Data/MapServer/1";
  const one = async (win) => {
    const stats = encodeURIComponent(JSON.stringify([{ statisticType: "count", onStatisticField: "OBJECTID", outStatisticFieldName: "n" }]));
    const where = encodeURIComponent(`sOccDate >= '${win.from}' AND sOccDate < '${win.toExcl}'`);
    const r = await getJson(`${layer}/query?where=${where}&groupByFieldsForStatistics=NIBRSClassCode&outStatistics=${stats}&f=json`);
    const c = emptyCounts();
    for (const f of r.features || []) { const k = INDY_MAP[f.attributes.NIBRSClassCode]; if (k) c[k] += Number(f.attributes.n); }
    return c;
  };
  const cur = await one(w.cur); await sleep(1500);
  const prior = await one(w.prior);
  return {
    cur, prior,
    population: 887642,
    source: "Indianapolis Metropolitan Police Department public incident data",
    source_url: "https://gis.indy.gov/server/rest/services/IMPD/IMPD_Public_Data/MapServer/1",
    police_dept: "Indianapolis Metropolitan Police Department",
    notes: [
      "Counts offenses by NIBRS class from IMPD's public incident layer, by date the offense occurred.",
      "IMPD's public data leaves out rape and other sex offenses, so the violent crime total is understated compared with the FBI's definition.",
      "Murder counts exclude justifiable and negligent homicide.",
    ],
  };
}

// ---------- assemble ----------
const CITIES = [
  { slug: "san-francisco", city: "San Francisco", state: "CA", run: pullSF },
  { slug: "oakland", city: "Oakland", state: "CA", run: pullOakland },
  { slug: "indianapolis", city: "Indianapolis", state: "IN", run: pullIndy },
];
const sum = (c, keys) => keys.reduce((n, k) => n + (c[k] || 0), 0);
const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 1000) / 10 : null);

function build(slug, city, state, w, r) {
  const rate = (n) => Math.round((n / r.population) * 100000 * 10) / 10;
  const group = (keys) => {
    const ttm = sum(r.cur, keys), prior = sum(r.prior, keys);
    return { ttm_count: ttm, prior_ttm_count: prior, yoy_change_pct: pct(ttm, prior), ttm_rate_per_100k: rate(ttm) };
  };
  const cats = {};
  for (const k of ALL) cats[k] = { ttm_count: r.cur[k], prior_ttm_count: r.prior[k], yoy_change_pct: pct(r.cur[k], r.prior[k]), ttm_rate_per_100k: rate(r.cur[k]) };
  return {
    slug, city, state,
    police_dept: r.police_dept,
    source: r.source, source_url: r.source_url,
    data_through: w.through,
    window: { from: w.cur.from, to_exclusive: w.cur.toExcl },
    population: r.population,
    population_note: "2020 Census count",
    violent: group(VIOLENT),
    property: group(PROPERTY),
    categories: cats,
    notes: r.notes,
    pulled_at: new Date().toISOString(),
  };
}

async function main() {
  const onlyIdx = process.argv.indexOf("--only");
  const only = onlyIdx >= 0 ? new Set((process.argv[onlyIdx + 1] || "").split(",")) : null;
  const w = windows();
  console.log(`Window: ${w.cur.from} up to (not including) ${w.cur.toExcl}; prior year ${w.prior.from} up to ${w.prior.toExcl}`);
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(OUTPUT_FILE, "utf8")); } catch (e) { /* first run */ }
  const out = { ...previous };
  const audit = [];
  const problems = [];
  for (const c of CITIES) {
    if (only && !only.has(c.slug)) continue;
    console.log(`\nPulling ${c.city}...`);
    try {
      const r = await c.run(w, audit);
      const rec = build(c.slug, c.city, c.state, w, r);
      out[c.slug] = rec;
      console.log(`  violent ${rec.violent.ttm_count} (${rec.violent.ttm_rate_per_100k}/100k, ${rec.violent.yoy_change_pct ?? "n/a"}% vs prior yr)`);
      console.log(`  property ${rec.property.ttm_count} (${rec.property.ttm_rate_per_100k}/100k, ${rec.property.yoy_change_pct ?? "n/a"}% vs prior yr)`);
      console.log("  " + ALL.map((k) => `${k}=${r.cur[k]}(prior ${r.prior[k]})`).join(", "));
    } catch (e) {
      problems.push(`${c.city}: ${e.message}`);
      console.log("  FAILED: " + e.message);
    }
  }
  if (audit.length) console.log("\n--- AUDIT (paste this to Claude) ---\n" + audit.join("\n"));
  if (problems.length) console.log("\nFailed (kept the previous record if there was one):\n  " + problems.join("\n  "));
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(out, null, 1));
  console.log(`\nDone. Saved ${Object.keys(out).length} cities to ${OUTPUT_FILE}`);
}

if (require.main === module) main();
module.exports = { windows, classifyOakland, classifySF, INDY_MAP };