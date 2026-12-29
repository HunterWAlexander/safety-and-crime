/**
 * Builds scripts/small-state-agencies.json from scripts/small-state-candidates.json.
 * Keeps City and County agencies (drops state police and universities, which don't describe a place).
 * The pull script then applies the 5,000-population floor and the usual quality filters.
 * HOW TO RUN (repo root):  node scripts/build-small-state-list.js
 */
const fs = require("fs");
const path = require("path");
const cand = JSON.parse(fs.readFileSync(path.join(__dirname, "small-state-candidates.json"), "utf8"));
const clean = (n) => n.replace(/\s+(Police Department|Police Dept\.?|Police|Sheriff'?s? (Office|Department)|Department of Public Safety)$/i, "").replace(/^City of\s+/i, "").trim();
const out = [];
for (const [state, list] of Object.entries(cand)) {
  for (const a of list) {
    if (a.type !== "City" && a.type !== "County") continue;
    let city = clean(a.agency_name);
    if (a.type === "County" && !/county|parish|borough/i.test(city)) city += " County";
    out.push({ city, state, ori: a.ori, agency_name: a.agency_name, type: a.type });
  }
  console.log(`${state}: ${out.filter((o) => o.state === state).length} agencies`);
}
fs.writeFileSync(path.join(__dirname, "small-state-agencies.json"), JSON.stringify(out, null, 1));
console.log(`\nWrote scripts/small-state-agencies.json (${out.length} agencies)`);
