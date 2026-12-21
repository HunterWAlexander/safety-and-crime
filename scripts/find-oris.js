/**
 * ORI finder — SafetyAndCrime.com
 * Looks up the FBI ORI code for each city's police department so you can paste
 * them into pull-fbi-data.js. Run it once.
 *
 * HOW TO RUN (from the repo root):
 *   node scripts/find-oris.js
 *
 * The key is read from scripts/fbi-key.txt (same as pull-fbi-data.js). It is not stored in this file.
 */

const fs = require("fs");
const path = require("path");

// Key lookup: FBI_API_KEY env var, or the local file scripts/fbi-key.txt (gitignored, never committed)
function loadKey() {
  if (process.env.FBI_API_KEY) return process.env.FBI_API_KEY.trim();
  for (const p of [path.join(__dirname, "fbi-key.txt"), path.join(process.cwd(), "scripts", "fbi-key.txt")]) {
    try {
      const k = fs.readFileSync(p, "utf8").trim();
      if (k) return k;
    } catch (e) { /* try next */ }
  }
  return "PASTE_YOUR_REAL_KEY_HERE";
}
const API_KEY = loadKey();

const CITIES = [
  { city: "New York", state: "NY", match: ["new york city police department", "new york police department"] },
  { city: "Los Angeles", state: "CA", match: ["los angeles police department"] },
  { city: "Chicago", state: "IL", match: ["chicago police department"] },
  { city: "Phoenix", state: "AZ", match: ["phoenix police department"] },
  { city: "Philadelphia", state: "PA", match: ["philadelphia police department"] },
  { city: "San Antonio", state: "TX", match: ["san antonio police department"] },
  { city: "San Diego", state: "CA", match: ["san diego police department"] },
  { city: "Dallas", state: "TX", match: ["dallas police department"] },
  { city: "San Jose", state: "CA", match: ["san jose police department"] },
];

// The agency list is grouped by county, so walk the whole thing and collect every
// object that has an "ori" field.
function collectAgencies(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => collectAgencies(n, out));
  else if (node && typeof node === "object") {
    if (node.ori && node.agency_name) out.push(node);
    else Object.values(node).forEach((n) => collectAgencies(n, out));
  }
  return out;
}

async function main() {
  if (API_KEY === "PASTE_YOUR_REAL_KEY_HERE") {
    console.error("\nNo API key found. Create scripts/fbi-key.txt containing just your key.\n");
    process.exit(1);
  }

  const byState = {};
  const lines = [];

  for (const c of CITIES) {
    if (!byState[c.state]) {
      const url = `https://api.usa.gov/crime/fbi/cde/agency/byStateAbbr/${c.state}?API_KEY=${API_KEY}`;
      const res = await fetch(url);
      if (!res.ok) {
        console.log(`${c.city}: HTTP ${res.status} fetching ${c.state} agencies`);
        continue;
      }
      byState[c.state] = collectAgencies(await res.json());
      await new Promise((r) => setTimeout(r, 300));
    }

    const all = byState[c.state];
    const hits = all.filter((a) => c.match.includes(String(a.agency_name).toLowerCase()));

    console.log(`\n${c.city}, ${c.state}`);
    if (!hits.length) {
      const near = all
        .filter((a) => String(a.agency_name).toLowerCase().includes(c.city.toLowerCase()))
        .slice(0, 8);
      console.log("  No exact match. Closest names:");
      near.forEach((a) => console.log(`    ${a.ori}  ${a.agency_name}  (${a.agency_type_name})`));
      continue;
    }
    hits.forEach((a) => console.log(`  ${a.ori}  ${a.agency_name}  (${a.agency_type_name})`));
    const best = hits.find((a) => a.agency_type_name === "City") || hits[0];
    lines.push(`  { city: "${c.city}", state: "${c.state}", ori: "${best.ori}" },`);
  }

  console.log("\n\n---- Paste these into the AGENCIES list in pull-fbi-data.js ----\n");
  console.log(lines.join("\n"));
}

main();
