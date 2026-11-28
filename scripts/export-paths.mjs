// Builds the default demo dataset and writes:
//   data/example-touches.csv, data/example-leads.csv – first 200 leads, to show the
//                                                     upload format (the app generates the full sample itself)
//   data/paths.csv                                  – path table for ChannelAttribution
//   data/js-results.json                            – this repo's model output
// Usage: node scripts/export-paths.mjs
import { writeFileSync } from "node:fs";
import { generateDataset } from "../src/synth.js";
import { prepareTouches, buildJourneys, pathTable, DEFAULT_SETTINGS } from "../src/pipeline.js";
import { runAllModels } from "../src/models.js";
import { toCsv } from "../src/csv.js";

const ds = generateDataset({});
const exampleIds = new Set(ds.leads.slice(0, 200).map((l) => l.lead_id));
writeFileSync("data/example-touches.csv", toCsv(ds.touches.filter((t) => exampleIds.has(t.lead_id)), ["lead_id", "timestamp", "url", "touch_type", "referrer"]));
writeFileSync("data/example-leads.csv", toCsv(ds.leads.slice(0, 200), ["lead_id", "university", "created_at", "qualified_at", "enrolled_at"]));

const byLead = prepareTouches(ds.touches, DEFAULT_SETTINGS);
const { journeys } = buildJourneys(byLead, ds.leads, DEFAULT_SETTINGS);
const paths = pathTable(journeys);
writeFileSync("data/paths.csv", toCsv(paths.map((p) => ({ path: p.path, total_conversions: p.conversions, total_null: p.nulls })), ["path", "total_conversions", "total_null"]));

const out = {};
for (const order of [1, 2, 3]) {
  const r = runAllModels(paths, order);
  out[`order_${order}`] = { removal_effects: r.markov.removalEffects, markov: r.credit.markov };
  if (order === 1) Object.assign(out, { first: r.credit.first, last: r.credit.last, linear: r.credit.linear, ushaped: r.credit.ushaped });
}
writeFileSync("data/js-results.json", JSON.stringify(out, null, 2));
console.log(`touches=${ds.touches.length} leads=${ds.leads.length} paths=${paths.length}`);
