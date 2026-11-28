// Quick stability check shared by the explainer and budget tabs: Markov on
// two random halves of the leads. If any channel's share moves by more than
// 5 points between halves, there isn't enough data to trust Markov yet.

import { pathTable } from "./pipeline.js";
import { markovModel } from "./models.js";

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function stabilityCheck(journeys, order = 1, threshold = 0.05) {
  const a = markovModel(pathTable(journeys.filter((j) => hash(j.lead_id) % 2 === 0)), order);
  const b = markovModel(pathTable(journeys.filter((j) => hash(j.lead_id) % 2 === 1)), order);
  let worst = 0;
  for (const c of new Set([...Object.keys(a.shares), ...Object.keys(b.shares)])) {
    worst = Math.max(worst, Math.abs((a.shares[c] ?? 0) - (b.shares[c] ?? 0)));
  }
  return { worst, stable: worst <= threshold };
}
