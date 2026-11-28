// Touch log → journeys.
//
// The conversion is enrolment. For each lead: parse every touch, keep the
// ones inside the lookback window that end at the enrolment (or at the last touch for leads that never
// converted), label lead submits as new / re-engagement / re-acquired, and
// merge consecutive touches from the same channel into one step.

import { parseTouch } from "./parse.js";

const DAY = 24 * 60 * 60 * 1000;

export const DEFAULT_SETTINGS = {
  lookbackDays: 120,
  // Leads younger than this at export time are left out: they haven't had
  // time to enrol yet, so counting them as failed journeys would bias Markov.
  minLeadAgeDays: 60,
  reengagementDays: 45,
  collapseRepeats: true,
  splitBrand: false,
  markovOrder: 1,
  splitRule: "step", // "step" | "touch"
  reconcile: true,
};

export function toMs(ts) {
  if (ts === null || ts === undefined || ts === "") return null;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? null : ms;
}

// Every row is an enquiry: a lead lands on a page and submits the enquiry
// form, and the landing URL is recorded. There is no click or visit data, so
// a nurture message only shows up when it leads to an enquiry.
//
// Parse and label every enquiry once; the result does not depend on the
// window settings, so it can be cached while those change.
export function prepareTouches(touches, settings) {
  const byLead = new Map();
  for (const t of touches) {
    // Counsellor calls are a sales action, not a marketing channel: not modelled.
    // (Only relevant if an export happens to include them.)
    if ((t.touch_type ?? "").toLowerCase() === "call") continue;
    const ms = toMs(t.timestamp);
    if (ms === null) continue;
    const parsed = parseTouch(t.url, {
      referrer: t.referrer,
      splitBrand: settings.splitBrand,
    });
    const row = { ...t, ms, ...parsed };
    if (!byLead.has(t.lead_id)) byLead.set(t.lead_id, []);
    byLead.get(t.lead_id).push(row);
  }
  for (const list of byLead.values()) {
    list.sort((a, b) => a.ms - b.ms);
    labelSubmits(list, settings.reengagementDays);
  }
  return byLead;
}

// First enquiry = new lead; later ones are re-engagements if they come
// within the window of the previous enquiry, otherwise re-acquisitions.
function labelSubmits(list, reengagementDays) {
  let previousSubmit = null;
  for (const t of list) {
    if (previousSubmit === null) t.label = "new_lead";
    else if (t.ms - previousSubmit <= reengagementDays * DAY) t.label = "reengagement";
    else t.label = "reacquired";
    previousSubmit = t.ms;
  }
}

// Latest timestamp anywhere in the export, used as "today" for lead age.
export function dataEndMs(byLead, leads) {
  let end = -Infinity;
  for (const list of byLead.values()) for (const t of list) end = Math.max(end, t.ms);
  for (const lead of leads) {
    for (const k of ["created_at", "enrolled_at"]) {
      const ms = toMs(lead[k]);
      if (ms !== null) end = Math.max(end, ms);
    }
  }
  return end;
}

export function buildJourneys(byLead, leads, settings) {
  const journeys = [];
  let dropped = 0;
  let immature = 0;
  const minAge = settings.minLeadAgeDays ?? 0;
  const end = minAge > 0 ? dataEndMs(byLead, leads) : Infinity;
  const cutoff = end - minAge * DAY;

  for (const lead of leads) {
    const all = byLead.get(lead.lead_id) ?? [];
    const createdMs = toMs(lead.created_at) ?? all[0]?.ms ?? null;
    if (minAge > 0 && createdMs !== null && createdMs > cutoff) {
      immature++;
      continue;
    }
    const convMs = toMs(lead.enrolled_at);
    const converted = convMs !== null;

    const eligible = converted ? all.filter((t) => t.ms <= convMs) : all;
    if (eligible.length === 0) {
      dropped++;
      continue;
    }
    const anchor = converted ? convMs : eligible[eligible.length - 1].ms;
    const inWindow = eligible.filter((t) => t.ms >= anchor - settings.lookbackDays * DAY);
    if (inWindow.length === 0) {
      dropped++;
      continue;
    }

    journeys.push({
      lead_id: lead.lead_id,
      university: lead.university ?? inWindow[0].university,
      converted,
      conversionMs: convMs,
      anchorMs: anchor,
      sourceOfRecord: all.find((t) => t.label === "new_lead")?.channel ?? null,
      touches: inWindow,
      steps: toSteps(inWindow, settings.collapseRepeats),
    });
  }
  return { journeys, dropped, immature, cutoffMs: minAge > 0 ? cutoff : null };
}

// Each step is one channel plus the indexes of the touches it covers.
export function toSteps(touches, collapse) {
  const steps = [];
  touches.forEach((t, i) => {
    const last = steps[steps.length - 1];
    if (collapse && last && last.channel === t.channel) last.touchIdx.push(i);
    else steps.push({ channel: t.channel, touchIdx: [i] });
  });
  return steps;
}

// Aggregate journeys into the path table ChannelAttribution expects:
// path ("a > b > c"), total_conversions, total_null.
export function pathTable(journeys) {
  const table = new Map();
  for (const j of journeys) {
    const key = j.steps.map((s) => s.channel).join(" > ");
    if (!table.has(key)) table.set(key, { path: key, conversions: 0, nulls: 0 });
    const row = table.get(key);
    if (j.converted) row.conversions++;
    else row.nulls++;
  }
  return [...table.values()];
}

// Share of paid enquiries that came from leads who already existed.
export function reengagementStats(byLead) {
  const out = { paidSubmits: 0, paidNew: 0, paidReengagement: 0, paidReacquired: 0 };
  for (const list of byLead.values()) {
    for (const t of list) {
      if (!t.channel.startsWith("google_cpc") && t.channel !== "meta_paid_social") continue;
      out.paidSubmits++;
      if (t.label === "new_lead") out.paidNew++;
      else if (t.label === "reengagement") out.paidReengagement++;
      else out.paidReacquired++;
    }
  }
  return out;
}
