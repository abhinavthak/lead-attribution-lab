import test from "node:test";
import assert from "node:assert/strict";

import { parseTouch } from "../src/parse.js";
import { positionWeights, markovModel, heuristicModel } from "../src/models.js";
import { toSteps, prepareTouches, buildJourneys, DEFAULT_SETTINGS } from "../src/pipeline.js";
import { touchCredits, leadLevelMarkov } from "../src/leadCredit.js";
import { parseCsv, toCsv } from "../src/csv.js";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("toy example: removal effects A=0.5, B=1.0 → shares 1/3, 2/3", () => {
  const paths = [
    { path: "A > B", conversions: 1, nulls: 0 },
    { path: "A", conversions: 0, nulls: 1 },
    { path: "B", conversions: 1, nulls: 0 },
  ];
  const m = markovModel(paths, 1);
  close(m.baseConversionRate, 2 / 3);
  close(m.removalEffects.A, 0.5);
  close(m.removalEffects.B, 1);
  close(m.attributed.A, 2 / 3);
  close(m.attributed.B, 4 / 3);
});

test("Markov handles loops (A > B > A)", () => {
  const m = markovModel(
    [
      { path: "A > B > A", conversions: 2, nulls: 1 },
      { path: "B", conversions: 0, nulls: 3 },
    ],
    1,
  );
  assert.ok(m.removalEffects.A > 0 && m.removalEffects.A <= 1);
  close(m.attributed.A + m.attributed.B, 2);
});

test("U-shaped weights", () => {
  assert.deepEqual(positionWeights("ushaped", 1), [1]);
  assert.deepEqual(positionWeights("ushaped", 2), [0.5, 0.5]);
  const w = positionWeights("ushaped", 4);
  close(w[0], 0.4);
  close(w[1], 0.1);
  close(w[3], 0.4);
});

test("heuristics credit converting paths only", () => {
  const paths = [
    { path: "A > B > C", conversions: 2, nulls: 5 },
    { path: "C", conversions: 0, nulls: 9 },
  ];
  assert.deepEqual(heuristicModel(paths, "first"), { A: 2, B: 0, C: 0 });
  assert.deepEqual(heuristicModel(paths, "last"), { A: 0, B: 0, C: 2 });
});

test("URL parsing: gclid wins even without utm_source; utm_Medium is case-insensitive", () => {
  const t = parseTouch(
    "https://www.university.example/online-mca-lp?source=UnivA&media=IGAW-Search&campaign=S-Online-MCA&utm_Medium=Search&gad_campaignid=244&gclid=abc",
  );
  assert.equal(t.channel, "google_cpc");
  assert.equal(t.rule, "gclid present");
  assert.equal(t.tags.campaign, "S-Online-MCA");
  assert.equal(t.tags.campaign_id, "244");
  assert.equal(t.tags.program, "MCA");
  assert.equal(t.university, "univa");
});

test("URL parsing: placeholders dropped, media=Instagram → influencer, referrer → organic", () => {
  const p = parseTouch("https://x.example/online-mba?utm_source=Google&utm_Medium=Search&utm_gender={gender}");
  assert.equal(p.channel, "google_cpc");
  assert.equal(parseTouch("https://x.example/influencer?source=UnivA&media=Instagram&campaign=CT").channel, "instagram_influencer");
  assert.equal(parseTouch("https://x.example/online-mba", { referrer: "https://www.google.com/" }).channel, "google_organic");
  assert.equal(parseTouch("https://x.example/online-mba").channel, "direct");
  assert.equal(parseTouch("https://x.example/?utm_source=whatsapp&utm_medium=nurture").channel, "whatsapp");
});

test("brand split uses the campaign name", () => {
  const url = "https://x.example/online-mba-lp?campaign=S-Brand-MBA&gclid=1";
  assert.equal(parseTouch(url, { splitBrand: true }).channel, "google_cpc_brand");
  assert.equal(parseTouch(url.replace("Brand", "Generic"), { splitBrand: true }).channel, "google_cpc_nonbrand");
});

test("worked example: per-step split gives 37.5% / 25% / 4 × 9.375%", () => {
  const channels = ["g", "i", "g", "g", "g", "g"];
  const touches = channels.map((channel) => ({ channel }));
  const journey = { touches, steps: toSteps(touches, true), converted: true };
  assert.equal(journey.steps.length, 3);
  const credits = touchCredits(journey, "markov", { g: 0.3, i: 0.1 }, "step");
  [0.375, 0.25, 0.09375, 0.09375, 0.09375, 0.09375].forEach((v, k) => close(credits[k], v));
  const perTouch = touchCredits(journey, "markov", { g: 0.3, i: 0.1 }, "touch");
  close(perTouch[0], 0.15);
  const u = touchCredits(journey, "ushaped", {}, "step");
  close(u[0], 0.4);
  close(u[1], 0.2);
  close(u[5], 0.1);
});

test("reconciliation makes lead-level sums equal channel-level totals", () => {
  const mk = (id, chs, converted) => {
    const touches = chs.map((channel) => ({ channel }));
    return { lead_id: id, touches, steps: toSteps(touches, true), converted };
  };
  const journeys = [mk(1, ["A", "B"], true), mk(2, ["A"], true), mk(3, ["B"], false)];
  const markov = { removalEffects: { A: 0.6, B: 0.4 }, attributed: { A: 1.2, B: 0.8 } };
  const raw = leadLevelMarkov(journeys, markov, { reconcile: false });
  const sum = (res, c) =>
    res.rows.reduce((s, r) => s + r.credits.reduce((a, v, i) => a + (r.journey.touches[i].channel === c ? v : 0), 0), 0);
  close(sum(raw, "A"), 1.6);
  const fixed = leadLevelMarkov(journeys, markov, { reconcile: true });
  close(sum(fixed, "A"), 1.2);
  close(sum(fixed, "B"), 0.8);
});

test("pipeline: lookback, conversion cut-off, re-engagement labels", () => {
  const touches = [
    { lead_id: "L1", timestamp: "2026-05-01T10:00:00+05:30", url: "https://x.example/a?gclid=1", touch_type: "lead_submit" },
    { lead_id: "L1", timestamp: "2026-09-01T10:00:00+05:30", url: "https://x.example/a?utm_source=whatsapp&utm_medium=reengagement", touch_type: "click" },
    { lead_id: "L1", timestamp: "2026-09-20T10:00:00+05:30", url: "https://x.example/a?gclid=2", touch_type: "lead_submit" },
    { lead_id: "L1", timestamp: "2026-10-01T10:00:00+05:30", url: "https://x.example/a?gclid=3", touch_type: "lead_submit" },
    { lead_id: "L1", timestamp: "2026-10-20T10:00:00+05:30", url: "https://x.example/a?gclid=4", touch_type: "lead_submit" },
  ];
  const leads = [{ lead_id: "L1", enrolled_at: "2026-10-05T10:00:00+05:30" }];
  const settings = { ...DEFAULT_SETTINGS, lookbackDays: 90, minLeadAgeDays: 0 };
  const byLead = prepareTouches(touches, settings);
  assert.deepEqual(byLead.get("L1").map((t) => t.label), ["new_lead", "click", "reacquired", "reengagement", "reengagement"]);
  const { journeys } = buildJourneys(byLead, leads, settings);
  // May touch is outside 90 days; Oct 20 is after conversion.
  assert.deepEqual(journeys[0].steps.map((s) => s.channel), ["whatsapp", "google_cpc"]);
  assert.equal(journeys[0].sourceOfRecord, "google_cpc");
});

test("CSV round trip with commas and quotes", () => {
  const rows = [{ a: "x,y", b: 'say "hi"' }];
  assert.deepEqual(parseCsv(toCsv(rows, ["a", "b"])), rows);
});

test("enrolment is the only conversion; recent leads are left out", () => {
  assert.equal("conversionEvent" in DEFAULT_SETTINGS, false);
  const touches = [
    { lead_id: "OLD", timestamp: "2026-08-01T10:00:00+05:30", url: "https://x.example/a?gclid=1", touch_type: "lead_submit" },
    { lead_id: "NEW", timestamp: "2026-11-20T10:00:00+05:30", url: "https://x.example/a?gclid=2", touch_type: "lead_submit" },
  ];
  const leads = [
    { lead_id: "OLD", created_at: "2026-08-01T10:00:00+05:30", enrolled_at: "2026-09-01T10:00:00+05:30" },
    { lead_id: "NEW", created_at: "2026-11-20T10:00:00+05:30", enrolled_at: "" },
  ];
  const byLead = prepareTouches(touches, DEFAULT_SETTINGS);
  const { journeys, immature } = buildJourneys(byLead, leads, DEFAULT_SETTINGS);
  assert.equal(immature, 1);
  assert.deepEqual(journeys.map((j) => j.lead_id), ["OLD"]);
  assert.equal(journeys[0].converted, true);
  assert.equal(journeys[0].conversionMs, Date.parse("2026-09-01T10:00:00+05:30"));
});

test("Markov lead credit falls back to an equal split when no channel has a removal effect", () => {
  const touches = ["a", "b"].map((channel) => ({ channel }));
  const journey = { touches, steps: toSteps(touches, true), converted: true };
  const credits = touchCredits(journey, "markov", {}, "step");
  close(credits[0], 0.5);
  close(credits[1], 0.5);
});

test("linear is not a model any more", () => {
  assert.throws(() => positionWeights("linear", 3));
});

test("counsellor calls are not modelled", () => {
  const touches = [
    { lead_id: "L1", timestamp: "2026-08-01T10:00:00+05:30", url: "https://x.example/a?gclid=1", touch_type: "lead_submit" },
    { lead_id: "L1", timestamp: "2026-08-02T10:00:00+05:30", url: "", touch_type: "call" },
    { lead_id: "L1", timestamp: "2026-08-03T10:00:00+05:30", url: "", touch_type: "CALL" },
    { lead_id: "L1", timestamp: "2026-08-04T10:00:00+05:30", url: "https://x.example/?utm_source=whatsapp&utm_medium=reengagement", touch_type: "click" },
  ];
  const byLead = prepareTouches(touches, DEFAULT_SETTINGS);
  assert.deepEqual(byLead.get("L1").map((t) => t.channel), ["google_cpc", "whatsapp"]);
  assert.equal("includeCalls" in DEFAULT_SETTINGS, false);
});
