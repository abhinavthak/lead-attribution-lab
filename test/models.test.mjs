import test from "node:test";
import assert from "node:assert/strict";

import { parseTouch } from "../src/parse.js";
import { positionWeights, markovModel, heuristicModel } from "../src/models.js";
import { toSteps, prepareTouches, buildJourneys, leadTypeForGap, leadStatus, DEFAULT_SETTINGS } from "../src/pipeline.js";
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

test("CSV round trip with commas and quotes", () => {
  const rows = [{ a: "x,y", b: 'say "hi"' }];
  assert.deepEqual(parseCsv(toCsv(rows, ["a", "b"])), rows);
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

const ist = (d, t = "10:00") => `2026-${d}T${t}:00+05:30`;

test("lead types follow the PRD gap rules", () => {
  const at = (s) => Date.parse(s);
  assert.equal(leadTypeForGap(null, at(ist("08-01"))), "new");
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("08-03", "18:00"))), "duplicate"); // 56 h
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("08-04", "10:00"))), "duplicate"); // exactly 72 h
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("08-04", "10:01"))), "reinquired");
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("08-16"))), "reinquired"); // 15 days
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("08-17"))), "reinitiated"); // 16 days
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("09-15"))), "reinitiated"); // 45 days
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("09-16"))), "reenabled"); // 46 days
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("10-30"))), "reenabled"); // 90 days
  assert.equal(leadTypeForGap(at(ist("08-01")), at(ist("10-31"))), "reset"); // 91 days
});

test("PRD example lead: duplicate doesn't restart the clock; Reset starts a new journey", () => {
  // Day 0 Meta, Day 0 +8h Google (duplicate), Day 10 Email, Day 35 Meta,
  // Day 100 organic, Day 200 Google (Reset), enrols Day 210.
  const rows = [
    { lead_id: "L", timestamp: ist("01-01"), url: "https://x.example/?utm_source=facebook&utm_medium=paid_social" },
    { lead_id: "L", timestamp: ist("01-01", "18:00"), url: "https://x.example/?gclid=1" },
    { lead_id: "L", timestamp: ist("01-11"), url: "https://x.example/?utm_source=email&utm_medium=reengagement" },
    { lead_id: "L", timestamp: ist("02-05"), url: "https://x.example/?utm_source=facebook&utm_medium=paid_social" },
    { lead_id: "L", timestamp: ist("04-11"), url: "https://x.example/mba", referrer: "https://www.google.com/" },
    { lead_id: "L", timestamp: ist("07-20"), url: "https://x.example/?gclid=2" },
  ];
  const settings = { ...DEFAULT_SETTINGS, minLeadAgeDays: 0 };
  const byLead = prepareTouches(rows, settings);
  assert.deepEqual(byLead.get("L").map((t) => t.label), ["new", "duplicate", "reinquired", "reinitiated", "reenabled", "reset"]);
  const { journeys } = buildJourneys(byLead, [{ lead_id: "L", enrolled_at: ist("07-30") }], settings);
  assert.deepEqual(journeys[0].steps.map((s) => s.channel), ["google_cpc"]);
  assert.equal(journeys[0].status.original, "meta_paid_social");
  assert.equal(journeys[0].status.firstTouch, "google_cpc");
  assert.equal(journeys[0].status.lastTouch, "google_cpc");
});

test("journey before enrolment keeps duplicates and drops later enquiries", () => {
  const rows = [
    { lead_id: "L", timestamp: ist("08-01"), url: "https://x.example/?utm_source=facebook&utm_medium=paid_social" },
    { lead_id: "L", timestamp: ist("08-01", "20:00"), url: "https://x.example/?gclid=1" },
    { lead_id: "L", timestamp: ist("08-20"), url: "https://x.example/?utm_source=whatsapp&utm_medium=reengagement" },
    { lead_id: "L", timestamp: ist("09-20"), url: "https://x.example/?gclid=2" },
  ];
  const settings = { ...DEFAULT_SETTINGS, minLeadAgeDays: 0 };
  const { journeys } = buildJourneys(prepareTouches(rows, settings), [{ lead_id: "L", enrolled_at: ist("09-01") }], settings);
  assert.deepEqual(journeys[0].steps.map((s) => s.channel), ["meta_paid_social", "google_cpc", "whatsapp"]);
});

test("journeys that started too recently are left out", () => {
  const rows = [
    { lead_id: "OLD", timestamp: ist("08-01"), url: "https://x.example/?gclid=1" },
    { lead_id: "NEW", timestamp: ist("11-20"), url: "https://x.example/?gclid=2" },
  ];
  const leads = [{ lead_id: "OLD", enrolled_at: ist("09-01") }, { lead_id: "NEW", enrolled_at: "" }];
  const { journeys, immature } = buildJourneys(prepareTouches(rows, DEFAULT_SETTINGS), leads, DEFAULT_SETTINGS);
  assert.equal(immature, 1);
  assert.deepEqual(journeys.map((j) => j.lead_id), ["OLD"]);
});

test("PRD touch-history rows: only enquiries count; UTM columns, click_id, Direct, no-UTM and Unknown", () => {
  const NO = "no utm parameters available";
  const base = { lead_id: "L", touch_type: "Enquiry", source: "", medium: "", campaign: "", content: "", term: "", reference_url: "", referrer_domain: "", click_id: "" };
  const rows = [
    { ...base, touch_ts: ist("08-01"), source: "google", medium: "cpc", campaign: "s-brand", reference_url: "https://x.example/mba" },
    { ...base, touch_ts: ist("08-02"), touch_type: "Call" },
    { ...base, touch_ts: ist("08-10"), click_id: "IwAR0abc", reference_url: "https://x.example/mba" },
    { ...base, touch_ts: ist("08-20"), source: "direct", medium: NO, reference_url: "https://x.example/mba" },
    { ...base, touch_ts: ist("09-01"), source: NO, medium: NO },
    { ...base, touch_ts: ist("09-10") },
    { ...base, touch_ts: ist("09-20"), referrer_domain: "chatgpt.com", reference_url: "https://x.example/mba", source: NO },
  ];
  const byLead = prepareTouches(rows, DEFAULT_SETTINGS);
  assert.deepEqual(byLead.get("L").map((t) => t.channel), ["google_cpc", "meta_paid_social", "direct", "aggregator", "unknown", "referral"]);
  const settings = { ...DEFAULT_SETTINGS, minLeadAgeDays: 0 };
  const { journeys, unknownTouches } = buildJourneys(byLead, [{ lead_id: "L", enrolled_at: "" }], settings);
  assert.equal(unknownTouches, 1);
  assert.equal(journeys[0].touches.some((t) => t.channel === "unknown"), false);
});

test("OTP status in media is ignored; aggregators get their own channel", () => {
  assert.equal(parseTouch("https://x.example/?media=OTP_nonVerified&gclid=1").channel, "google_cpc");
  assert.equal(parseTouch("https://x.example/?media=OTP_nonVerified").channel, "direct");
  assert.equal(parseTouch("https://x.example/?media=internshala").channel, "aggregator");
});

test("lead status: priority from days since last non-duplicate enquiry", () => {
  const rows = [
    { lead_id: "L", timestamp: ist("10-01"), url: "https://x.example/?gclid=1" },
    { lead_id: "L", timestamp: ist("10-20"), url: "https://x.example/?utm_source=whatsapp&utm_medium=reengagement" },
    { lead_id: "L", timestamp: ist("10-21"), url: "https://x.example/?gclid=2" },
  ];
  const list = prepareTouches(rows, DEFAULT_SETTINGS).get("L");
  const s = leadStatus(list, Date.parse(ist("11-05")));
  assert.equal(s.leadType, "reinitiated");
  assert.equal(s.daysSinceLastEnquiry, 16);
  assert.equal(s.priority, "P2");
  assert.equal(s.lastTouch, "google_cpc");
  assert.equal(s.enquiryCount, 3);
});

test("lead-level credit is not scaled by default, so every lead adds up to 100%", () => {
  assert.equal(DEFAULT_SETTINGS.reconcile, false);
  const mk = (id, chs) => {
    const touches = chs.map((channel) => ({ channel }));
    return { lead_id: id, touches, steps: toSteps(touches, true), converted: true };
  };
  const markov = { removalEffects: { A: 0.6, B: 0.4 }, attributed: { A: 1.2, B: 0.8 } };
  const res = leadLevelMarkov([mk(1, ["A", "B"]), mk(2, ["A"])], markov);
  res.rows.forEach((r) => close(r.credits.reduce((a, b) => a + b, 0), 1));
});

test("channel roles: discovery = New, re-engagement = returns (not duplicates), index vs volume", async () => {
  const { computeRoles } = await import("../src/roles.js");
  const rows = [
    { lead_id: "A", timestamp: ist("08-01"), url: "https://x.example/?utm_source=facebook&utm_medium=paid_social" },
    { lead_id: "A", timestamp: ist("08-01", "20:00"), url: "https://x.example/?gclid=1" },
    { lead_id: "A", timestamp: ist("08-20"), url: "https://x.example/?utm_source=whatsapp&utm_medium=reengagement" },
    { lead_id: "B", timestamp: ist("08-05"), url: "https://x.example/?gclid=2" },
  ];
  const settings = { ...DEFAULT_SETTINGS, minLeadAgeDays: 0 };
  const byLead = prepareTouches(rows, settings);
  const { journeys } = buildJourneys(byLead, [{ lead_id: "A", enrolled_at: ist("09-01") }, { lead_id: "B", enrolled_at: "" }], settings);
  const credit = { markov: { whatsapp: 1 }, last: { whatsapp: 1 } };
  const r = computeRoles({ byLead, journeys, credit, totalConversions: 1 });
  const get = (c) => r.rows.find((x) => x.channel === c);
  assert.equal(r.totals.newLeads, 2);
  assert.equal(r.totals.returns, 1); // the 8-hour Google enquiry is a duplicate
  assert.equal(get("whatsapp").reengagement, 1);
  assert.equal(get("whatsapp").bestAt, "reengagement");
  assert.equal(get("meta_paid_social").discovery, 0.5);
  close(get("meta_paid_social").index.discovery, (0.5 / 0.25) * 100);
});

