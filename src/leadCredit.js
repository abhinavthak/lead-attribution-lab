// Lead-level credit: how much of one lead's conversion each touch earns.
//
// 1. Work out each channel's share of the lead:
//    - heuristics: sum of that channel's position weights in the path
//    - Markov: the channel's removal effect, scaled so the lead's channels add to 1
// 2. Pass a channel's share down to its touches:
//    - "step":  split equally across the channel's steps, then across the
//               touches merged into each step (matches what the model saw)
//    - "touch": split equally across all of the channel's touches
// 3. Optional reconciliation (Markov only): rescale every channel so that
//    summing lead-level credit over all leads gives back the channel-level
//    Markov totals. Per-lead sums then drift away from exactly 1.

import { positionWeights } from "./models.js";

export function channelSharesForLead(steps, model, removalEffects) {
  const shares = {};
  if (steps.length === 0) return shares;
  if (model === "markov") {
    const distinct = [...new Set(steps.map((s) => s.channel))];
    const weights = distinct.map((c) => Math.max(0, removalEffects?.[c] ?? 0));
    const sum = weights.reduce((a, b) => a + b, 0);
    // No removal effect for any channel on this path: split it equally.
    distinct.forEach((c, i) => (shares[c] = sum === 0 ? 1 / distinct.length : weights[i] / sum));
    return shares;
  }
  const w = positionWeights(model, steps.length);
  steps.forEach((s, i) => (shares[s.channel] = (shares[s.channel] ?? 0) + w[i]));
  return shares;
}

export function touchCredits(journey, model, removalEffects, splitRule = "step") {
  const credits = new Array(journey.touches.length).fill(0);
  const steps = journey.steps;
  const shares = channelSharesForLead(steps, model, removalEffects);

  if (model !== "markov" && splitRule === "step") {
    // Position-based: each step keeps its own weight.
    const w = positionWeights(model, steps.length);
    steps.forEach((s, i) => s.touchIdx.forEach((t) => (credits[t] += w[i] / s.touchIdx.length)));
    return credits;
  }

  for (const [channel, share] of Object.entries(shares)) {
    const channelSteps = steps.filter((s) => s.channel === channel);
    if (splitRule === "step") {
      channelSteps.forEach((s) =>
        s.touchIdx.forEach((t) => (credits[t] += share / channelSteps.length / s.touchIdx.length)),
      );
    } else {
      const idx = channelSteps.flatMap((s) => s.touchIdx);
      idx.forEach((t) => (credits[t] += share / idx.length));
    }
  }
  return credits;
}

// Lead-level Markov credit for every converting journey, plus the
// reconciliation against channel-level totals.
export function leadLevelMarkov(journeys, markov, { splitRule = "step", reconcile = false } = {}) {
  const rows = [];
  const raw = {};
  for (const j of journeys) {
    if (!j.converted) continue;
    const credits = touchCredits(j, "markov", markov.removalEffects, splitRule);
    rows.push({ journey: j, credits });
    j.touches.forEach((t, i) => (raw[t.channel] = (raw[t.channel] ?? 0) + credits[i]));
  }

  const factor = {};
  for (const c of Object.keys(raw)) {
    factor[c] = raw[c] > 0 ? (markov.attributed[c] ?? 0) / raw[c] : 1;
  }
  if (reconcile) {
    for (const row of rows) {
      row.credits = row.credits.map((v, i) => v * factor[row.journey.touches[i].channel]);
    }
  }

  const gap = Object.keys(raw)
    .map((c) => ({
      channel: c,
      channelLevel: markov.attributed[c] ?? 0,
      leadLevelSum: raw[c],
      factor: factor[c],
    }))
    .sort((a, b) => b.channelLevel - a.channelLevel);

  return { rows, gap, factor };
}
