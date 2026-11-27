// Attribution models.
//
// Heuristics (first touch, last touch, linear, U-shaped) work per journey.
// The Markov model follows ChannelAttribution's definition: build a k-order
// transition graph from all journeys (converting and not), compute the
// probability of reaching "conversion" from "start", then remove each channel
// in turn (send its traffic to "null") and measure how much that probability
// falls. Credit is proportional to that removal effect.
//
// ChannelAttribution estimates those probabilities by simulation; here they
// are solved exactly, so results match it up to its simulation noise.

export const MODELS = [
  { id: "markov", label: "Markov" },
  { id: "first", label: "First touch" },
  { id: "last", label: "Last touch" },
  { id: "ushaped", label: "U-shaped" },
  { id: "linear", label: "Linear" },
];

// Weight per position for a path of n steps.
export function positionWeights(model, n) {
  if (n === 0) return [];
  if (model === "first") return Array.from({ length: n }, (_, i) => (i === 0 ? 1 : 0));
  if (model === "last") return Array.from({ length: n }, (_, i) => (i === n - 1 ? 1 : 0));
  if (model === "linear") return Array.from({ length: n }, () => 1 / n);
  if (model === "ushaped") {
    if (n === 1) return [1];
    if (n === 2) return [0.5, 0.5];
    const middle = 0.2 / (n - 2);
    return Array.from({ length: n }, (_, i) => (i === 0 || i === n - 1 ? 0.4 : middle));
  }
  throw new Error(`Unknown heuristic model: ${model}`);
}

// Conversions credited to each channel by a heuristic model.
export function heuristicModel(paths, model) {
  const credit = {};
  for (const row of paths) {
    if (row.conversions === 0) continue;
    const channels = splitPath(row.path);
    const w = positionWeights(model, channels.length);
    channels.forEach((c, i) => {
      credit[c] = (credit[c] ?? 0) + w[i] * row.conversions;
    });
  }
  return credit;
}

export function splitPath(path) {
  return path
    .split(">")
    .map((s) => s.trim())
    .filter(Boolean);
}

const START = "(start)";
const CONV = "(conversion)";
const NULL = "(null)";

function stateName(channels, i, order) {
  return channels.slice(Math.max(0, i - order + 1), i + 1).join(" > ");
}

// Transition counts between k-order states.
export function buildTransitions(paths, order = 1) {
  const counts = new Map(); // from → Map(to → weight)
  const stateChannels = new Map(); // state → Set of channels in it
  const add = (from, to, w) => {
    if (w === 0) return;
    if (!counts.has(from)) counts.set(from, new Map());
    const m = counts.get(from);
    m.set(to, (m.get(to) ?? 0) + w);
  };

  for (const row of paths) {
    const channels = splitPath(row.path);
    const total = row.conversions + row.nulls;
    if (channels.length === 0 || total === 0) continue;
    let prev = START;
    channels.forEach((_, i) => {
      const s = stateName(channels, i, order);
      if (!stateChannels.has(s)) stateChannels.set(s, new Set(channels.slice(Math.max(0, i - order + 1), i + 1)));
      add(prev, s, total);
      prev = s;
    });
    add(prev, CONV, row.conversions);
    add(prev, NULL, row.nulls);
  }

  const probs = new Map();
  for (const [from, m] of counts) {
    let sum = 0;
    for (const w of m.values()) sum += w;
    const p = new Map();
    for (const [to, w] of m) p.set(to, w / sum);
    probs.set(from, p);
  }
  return { probs, stateChannels };
}

// Probability of reaching conversion from start. States containing any
// channel in `removed` are treated as null (absorbing, no conversion).
export function conversionProbability({ probs, stateChannels }, removed = null) {
  const isRemoved = (s) => {
    if (removed === null) return false;
    const set = stateChannels.get(s);
    return set ? set.has(removed) : false;
  };
  const value = new Map();
  const states = [...probs.keys()].filter((s) => s !== START);
  for (const s of states) value.set(s, 0);

  const valueOf = (s) => {
    if (s === CONV) return 1;
    if (s === NULL) return 0;
    if (isRemoved(s)) return 0;
    return value.get(s) ?? 0;
  };

  // Gauss–Seidel iteration on the absorbing chain. Every state either
  // reaches an absorbing state or loops, so this converges.
  for (let iter = 0; iter < 100000; iter++) {
    let delta = 0;
    for (const s of states) {
      if (isRemoved(s)) continue;
      let v = 0;
      for (const [to, p] of probs.get(s)) v += p * valueOf(to);
      delta = Math.max(delta, Math.abs(v - value.get(s)));
      value.set(s, v);
    }
    if (delta < 1e-13) break;
  }

  let start = 0;
  for (const [to, p] of probs.get(START) ?? []) start += p * valueOf(to);
  return start;
}

export function markovModel(paths, order = 1) {
  const graph = buildTransitions(paths, order);
  const channels = new Set();
  let totalConversions = 0;
  let totalJourneys = 0;
  for (const row of paths) {
    splitPath(row.path).forEach((c) => channels.add(c));
    totalConversions += row.conversions;
    totalJourneys += row.conversions + row.nulls;
  }

  const base = conversionProbability(graph);
  const removalEffects = {};
  for (const c of channels) {
    const without = conversionProbability(graph, c);
    removalEffects[c] = base > 0 ? 1 - without / base : 0;
  }
  const reSum = Object.values(removalEffects).reduce((a, b) => a + b, 0);
  const shares = {};
  const attributed = {};
  for (const c of channels) {
    shares[c] = reSum > 0 ? removalEffects[c] / reSum : 0;
    attributed[c] = shares[c] * totalConversions;
  }

  return {
    order,
    baseConversionRate: base,
    observedConversionRate: totalJourneys > 0 ? totalConversions / totalJourneys : 0,
    totalConversions,
    totalJourneys,
    removalEffects,
    shares,
    attributed,
    graph,
  };
}

// Run every model on the same path table.
export function runAllModels(paths, order = 1) {
  const markov = markovModel(paths, order);
  const credit = {
    markov: markov.attributed,
    first: heuristicModel(paths, "first"),
    last: heuristicModel(paths, "last"),
    ushaped: heuristicModel(paths, "ushaped"),
    linear: heuristicModel(paths, "linear"),
  };
  return { markov, credit };
}
