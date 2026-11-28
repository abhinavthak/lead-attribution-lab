// Enquiry log → journeys, following the AR report PRD.
//
// Every row is an enquiry: a lead form submission with its landing URL.
// Other touches in the touch history (calls, WhatsApp chats, chatbot…) are
// logged only and ignored here, as the PRD says.
//
// Each enquiry gets a lead type from the gap since the last non-duplicate
// enquiry (PRD §5):
//   ≤ 72 hours   Duplicate      (last-touch updates; the clock doesn't restart)
//   3–15 days    Re-inquired
//   16–45 days   Reinitiated
//   46–90 days   Re-enabled
//   91+ days     Reset          (a new journey starts; first-touch resets)
//
// A journey runs from the lead's latest New/Reset enquiry up to enrolment (or
// to its last enquiry if it never enrolled). Enquiries whose capture failed
// ("Unknown") keep their place in the timeline but carry no channel, so they
// are left out of the path. Consecutive enquiries from the same channel are
// merged into one step.

import { parseTouch } from "./parse.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const IST_OFFSET = 330 * 60 * 1000;

export const LEAD_TYPES = [
  { id: "new", label: "New", rule: "First enquiry" },
  { id: "duplicate", label: "Duplicate", rule: "Up to 72 hours" },
  { id: "reinquired", label: "Re-inquired", rule: "3–15 days" },
  { id: "reinitiated", label: "Reinitiated", rule: "16–45 days" },
  { id: "reenabled", label: "Re-enabled", rule: "46–90 days" },
  { id: "reset", label: "Reset", rule: "91+ days" },
];

export const PRIORITIES = [
  { id: "P0", max: 7, rule: "0–7 days" },
  { id: "P1", max: 15, rule: "8–15 days" },
  { id: "P2", max: 30, rule: "16–30 days" },
  { id: "P3", max: 45, rule: "31–45 days" },
  { id: "P4", max: 90, rule: "46–90 days" },
  { id: "Dormant", max: Infinity, rule: "91+ days" },
];

export const DEFAULT_SETTINGS = {
  // Journeys that started this close to the export date are left out: they
  // haven't had time to enrol yet, so they would look like failed journeys.
  minLeadAgeDays: 60,
  collapseRepeats: true,
  splitBrand: false,
  markovOrder: 1,
  splitRule: "step", // "step" | "touch"
  // Off by default: each lead's credit adds up to 100%. Lead-level credit is
  // a drill-down; budget decisions use the channel-level Markov totals.
  reconcile: false,
};

export function toMs(ts) {
  if (ts === null || ts === undefined || ts === "") return null;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? null : ms;
}

// Calendar-day difference in IST.
export function istDayDiff(fromMs, toMsValue) {
  const day = (ms) => Math.floor((ms + IST_OFFSET) / DAY);
  return day(toMsValue) - day(fromMs);
}

export function leadTypeForGap(prevMs, ms) {
  if (prevMs === null) return "new";
  if (ms - prevMs <= 72 * HOUR) return "duplicate";
  const days = istDayDiff(prevMs, ms);
  if (days <= 15) return "reinquired";
  if (days <= 45) return "reinitiated";
  if (days <= 90) return "reenabled";
  return "reset";
}

export function priorityForDays(days) {
  return PRIORITIES.find((p) => days <= p.max).id;
}

const first = (...values) => values.find((v) => v !== undefined && v !== null && String(v).trim() !== "") ?? "";

// Rows can come in two shapes:
//   simple:            lead_id, timestamp, url, referrer
//   PRD touch history: lead_id, touch_ts, touch_type, source, medium, campaign,
//                      content, term, reference_url, referrer_domain, click_id,
//                      ip_state, ip_city
function isEnquiry(t) {
  const type = String(t.touch_type ?? "").trim().toLowerCase();
  return type === "" || type.startsWith("enquir") || type.startsWith("inquir") || type === "lead_submit" || type === "lead form";
}

// Parse and classify every enquiry once. Depends only on splitBrand, so it
// can be cached while the other settings change.
export function prepareTouches(rows, settings) {
  const byLead = new Map();
  for (const t of rows) {
    if (!isEnquiry(t)) continue;
    const timestamp = first(t.timestamp, t.touch_ts);
    const ms = toMs(timestamp);
    if (ms === null) continue;
    const url = first(t.url, t.reference_url);
    const parsed = parseTouch(url, {
      referrer: first(t.referrer, t.referrer_domain),
      utm: { source: t.source, medium: t.medium, campaign: t.campaign, content: t.content, term: t.term },
      clickId: t.click_id,
      splitBrand: settings.splitBrand,
    });
    const row = {
      lead_id: t.lead_id,
      timestamp,
      url,
      ms,
      ...parsed,
      tags: { ...parsed.tags, state: first(t.ip_state) || null },
    };
    if (!byLead.has(t.lead_id)) byLead.set(t.lead_id, []);
    byLead.get(t.lead_id).push(row);
  }
  for (const list of byLead.values()) {
    list.sort((a, b) => a.ms - b.ms);
    classify(list);
  }
  return byLead;
}

// Lead type per enquiry, measured from the last non-duplicate enquiry.
function classify(list) {
  let anchor = null;
  let journey = 0;
  for (const t of list) {
    t.label = leadTypeForGap(anchor, t.ms);
    if (t.label === "reset") journey++;
    t.journey = journey;
    if (t.label !== "duplicate") anchor = t.ms;
  }
}

// Latest timestamp anywhere in the export, used as "today".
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

// Where a lead stands on the export date: lead type, priority, and the three
// attribution views from the PRD (original / first-touch / last-touch).
export function leadStatus(list, endMs) {
  if (!list || list.length === 0) return null;
  const anchorTouch = [...list].reverse().find((t) => t.label !== "duplicate") ?? list[0];
  const days = istDayDiff(anchorTouch.ms, endMs);
  const known = (arr) => arr.filter((t) => t.channel !== "unknown");
  const currentJourney = list.filter((t) => t.journey === list[list.length - 1].journey);
  return {
    leadType: anchorTouch.label,
    daysSinceLastEnquiry: days,
    priority: priorityForDays(days),
    enquiryCount: list.length,
    original: known(list)[0]?.channel ?? null,
    firstTouch: known(currentJourney)[0]?.channel ?? null,
    lastTouch: known(list).at(-1)?.channel ?? null,
  };
}

export function buildJourneys(byLead, leads, settings) {
  const journeys = [];
  let dropped = 0;
  let immature = 0;
  let unknownTouches = 0;
  const end = dataEndMs(byLead, leads);
  const minAge = settings.minLeadAgeDays ?? 0;
  const cutoff = end - minAge * DAY;

  for (const lead of leads) {
    const all = byLead.get(lead.lead_id) ?? [];
    const convMs = toMs(lead.enrolled_at);
    const converted = convMs !== null;
    const eligible = converted ? all.filter((t) => t.ms <= convMs) : all;
    if (eligible.length === 0) {
      dropped++;
      continue;
    }
    // The journey that ends in enrolment (or the latest one) starts at the
    // last New/Reset enquiry.
    const journeyNo = eligible[eligible.length - 1].journey;
    const inJourney = eligible.filter((t) => t.journey === journeyNo);
    const startMs = inJourney[0].ms;
    if (minAge > 0 && startMs > cutoff) {
      immature++;
      continue;
    }
    const touches = inJourney.filter((t) => t.channel !== "unknown");
    unknownTouches += inJourney.length - touches.length;
    if (touches.length === 0) {
      dropped++;
      continue;
    }

    journeys.push({
      lead_id: lead.lead_id,
      university: lead.university ?? null,
      converted,
      conversionMs: convMs,
      startMs,
      anchorMs: converted ? convMs : touches[touches.length - 1].ms,
      journeyNo,
      status: leadStatus(all, end),
      touches,
      steps: toSteps(touches, settings.collapseRepeats),
    });
  }
  return { journeys, dropped, immature, unknownTouches, endMs: end, cutoffMs: minAge > 0 ? cutoff : null };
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

const isPaid = (c) => c.startsWith("google_cpc") || c === "meta_paid_social";

// Enquiries by lead type, overall and for paid channels.
export function leadTypeStats(byLead) {
  const all = Object.fromEntries(LEAD_TYPES.map((t) => [t.id, 0]));
  const paid = Object.fromEntries(LEAD_TYPES.map((t) => [t.id, 0]));
  let total = 0;
  let paidTotal = 0;
  for (const list of byLead.values()) {
    for (const t of list) {
      all[t.label]++;
      total++;
      if (isPaid(t.channel)) {
        paid[t.label]++;
        paidTotal++;
      }
    }
  }
  return { all, paid, total, paidTotal };
}

// Leads by priority on the export date.
export function priorityStats(byLead, endMs) {
  const out = Object.fromEntries(PRIORITIES.map((p) => [p.id, 0]));
  for (const list of byLead.values()) {
    const s = leadStatus(list, endMs);
    if (s) out[s.priority]++;
  }
  return out;
}
