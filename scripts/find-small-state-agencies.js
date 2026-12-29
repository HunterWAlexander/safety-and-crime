/**
 * Small-state agency finder — SafetyAndCrime.com
 * Lists every police agency the FBI has on file for states where our data is thin or missing
 * (AK, HI, VT, WV, LA, RI, ND, MT, MS, NH, WY, SD, DE, ME, DC), so we can pick which to add.
 * Writes scripts/small-state-candidates.json. Contains no key. Review it, then send it back.
 *
 * HOW TO RUN (from the repo root):   node scripts/find-small-state-agencies.js
 * The key is read from FBI_API_KEY or scripts/fbi-key.txt. Never paste a key into this file.
 */
const fs = require("fs");
const path = require("path");
function loadKey() {
  if (process.env.FBI_API_KEY) return process.env.FBI_API_KEY.trim();
  try { const k = fs.readFileSync(path.join(__dirname, "fbi-key.txt"), "utf8").trim(); if (k) return k; } catch (e) {}
  return null;
}
const API_KEY = loadKey();
const STATES = ["AK","HI","VT","WV","LA","RI","ND","MT","MS","NH","WY","SD","DE","ME","DC"];
const TYPES = new Set(["City", "County", "State Police", "University or College"]);

function collect(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => collect(n, out));
  else if (node && typeof node === "object") {
    if (node.ori && node.agency_name) out.push(node);
    else Object.values(node).forEach((n) => collect(n, out));
  }
  return out;
}

async function main() {
  if (!API_KEY) { console.error("No key found. Set FBI_API_KEY or create scripts/fbi-key.txt."); process.exit(1); }
  const out = {};
  for (const st of STATES) {
    const res = await fetch(`https://api.usa.gov/crime/fbi/cde/agency/byStateAbbr/${st}?API_KEY=${API_KEY}`);
    if (!res.ok) { console.log(`${st}: HTTP ${res.status}`); continue; }
    const all = collect(await res.json());
    const keep = all.filter((a) => TYPES.has(a.agency_type_name));
    out[st] = keep.map((a) => ({ ori: a.ori, agency_name: a.agency_name, type: a.agency_type_name, county: a.county_name || a.primary_county || null, nibrs: a.is_nibrs ?? null }));
    console.log(`${st}: ${all.length} agencies on file, ${keep.length} city/county/state-police/university`);
    await new Promise((r) => setTimeout(r, 300));
  }
  fs.writeFileSync(path.join(__dirname, "small-state-candidates.json"), JSON.stringify(out, null, 1));
  console.log("\nWrote scripts/small-state-candidates.json");
}
main();
