// Synthetic lead journeys, shaped like a real CRM touch-log export.
//
// The generator has a known "truth" so the models have something to find:
//  - WhatsApp clicks, counsellor calls and influencer touches raise the daily
//    chance a lead qualifies (they cause qualification);
//  - high-intent leads often search the brand name just before qualifying
//    (brand search follows intent, it barely causes anything) — the pattern
//    that makes last touch over-credit paid search;
//  - after qualifying, counsellor follow-up calls and WhatsApp clicks raise
//    the chance of enrolling; a brand search often comes right before
//    enrolment too (intent again);
//  - most leads never enrol, so the model sees failed journeys too.
//
// URLs deliberately carry the quirks seen in real exports: `utm_Medium` with a
// capital M, missing utm_source, unfilled {gender} placeholders, an internal
// `source` param holding the university, untagged legacy nurture links.

const DAY = 24 * 60 * 60 * 1000;
const DOMAIN = "https://www.university.example";
const UNIVERSITIES = ["UnivA", "UnivB", "UnivC"];
const PROGRAMS = ["mba", "bca", "mca", "bba"];
const INFLUENCERS = ["CareerTalks", "SkillUpWithRia", "TheMBADesk"];
const NONBRAND_TERMS = {
  mba: ["online mba", "best online mba affordable", "executive mba", "mba for working professionals"],
  bca: ["online bca", "bca distance education", ""],
  mca: ["online mca", "mca for working professionals", ""],
  bba: ["online bba", "bba distance", ""],
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

function weighted(rand, entries) {
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let r = rand() * total;
  for (const [value, w] of entries) {
    r -= w;
    if (r <= 0) return value;
  }
  return entries[entries.length - 1][0];
}

function token(rand, n) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  let s = "";
  for (let i = 0; i < n; i++) s += chars[Math.floor(rand() * chars.length)];
  return s;
}

// ISO timestamp in IST (+05:30).
export function toIST(ms) {
  const d = new Date(ms + 330 * 60 * 1000);
  return d.toISOString().slice(0, 19) + "+05:30";
}

function campaignId(rand) {
  return String(15000000000 + Math.floor(rand() * 9000000000));
}

const URLS = {
  google_nonbrand(rand, uni, prog) {
    const term = pick(rand, NONBRAND_TERMS[prog]);
    const dropSource = rand() < 0.12; // real exports sometimes lose utm_source
    const q = new URLSearchParams({
      source: uni,
      media: "IGAW-Search",
      campaign: `S-Online-${prog.toUpperCase()}-Generic`,
    });
    if (!dropSource) q.set("utm_source", "Google");
    q.set("utm_Medium", "Search");
    if (!dropSource) q.set("utm_campaign", campaignId(rand));
    q.set("utm_adgroup", String(130000000000 + Math.floor(rand() * 9e10)));
    q.set("utm_term", term);
    q.set("utm_device", rand() < 0.8 ? "m" : "c");
    q.set("match_type", pick(rand, ["b", "p", "e"]));
    q.set("gad_campaignid", campaignId(rand));
    let s = `${DOMAIN}/online-${prog}-lp?${q.toString()}`;
    if (rand() < 0.3) s += "&utm_gender={gender}&age={age}";
    return `${s}&gclid=${token(rand, 60)}`;
  },
  google_brand(rand, uni, prog) {
    const q = new URLSearchParams({
      source: uni,
      media: "IGAW-Search",
      campaign: `S-Brand-${prog.toUpperCase()}`,
      utm_source: "Google",
      utm_Medium: "Search",
      utm_campaign: campaignId(rand),
      utm_term: `${uni.toLowerCase()} online ${prog}`,
      utm_device: "m",
      match_type: "e",
      gclid: token(rand, 60),
    });
    return `${DOMAIN}/online-${prog}-lp?${q.toString()}`;
  },
  meta(rand, uni, prog) {
    const q = new URLSearchParams({
      utm_source: "facebook",
      utm_medium: "paid_social",
      utm_campaign: `meta_${prog}_leadgen_${pick(rand, ["oct", "nov"])}`,
      utm_content: `creative_${Math.floor(rand() * 12) + 1}`,
      fbclid: token(rand, 40),
    });
    return `${DOMAIN}/online-${prog}?${q.toString()}`;
  },
  influencer(rand, uni) {
    const q = new URLSearchParams({ source: uni, media: "Instagram", campaign: pick(rand, INFLUENCERS) });
    return `${DOMAIN}/influencer?${q.toString()}`;
  },
  organic(rand, uni, prog) {
    return `${DOMAIN}/online-${prog}`;
  },
  direct(rand, uni, prog) {
    return `${DOMAIN}/online-${prog}`;
  },
  owned(rand, uni, prog, channel, week) {
    const legacy = rand() < 0.15; // older templates used medium=nurture
    const q = new URLSearchParams({
      utm_source: channel,
      utm_medium: legacy ? "nurture" : "reengagement",
      utm_campaign: `nurture_${prog}_wk${week}`,
      utm_content: `tpl_${100 + Math.floor(rand() * 40)}`,
    });
    return `${DOMAIN}/online-${prog}?${q.toString()}`;
  },
};

export const DEFAULT_SAMPLE = { nLeads: 10000, seed: 42 };

export function generateDataset({
  nLeads = DEFAULT_SAMPLE.nLeads,
  seed = DEFAULT_SAMPLE.seed,
  start = "2026-04-01T00:00:00+05:30",
  exportDate = "2026-11-27T00:00:00+05:30",
} = {}) {
  const rand = mulberry32(seed);
  const startMs = Date.parse(start);
  const endMs = Date.parse(exportDate);
  const touches = [];
  const leads = [];

  for (let i = 0; i < nLeads; i++) {
    const leadId = `L-${String(10001 + i)}`;
    const uni = pick(rand, UNIVERSITIES);
    const prog = weighted(rand, [["mba", 5], ["bca", 2], ["mca", 2], ["bba", 1]]);
    const highIntent = rand() < 0.28;
    const createdMs = startMs + Math.floor(rand() * (endMs - startMs - 3 * DAY));
    const push = (ms, url, touchType, referrer = "") => {
      if (ms > endMs) return false;
      touches.push({ lead_id: leadId, timestamp: toIST(ms), url, touch_type: touchType, referrer });
      return true;
    };
    const timeOfDay = () => (8 + rand() * 14) * 60 * 60 * 1000;
    const dayStart = (ms) => ms - ((ms + 330 * 60 * 1000) % DAY);

    // Pre-lead visits (only visible because the form captured them).
    if (rand() < 0.3) {
      const n = rand() < 0.7 ? 1 : 2;
      for (let k = 0; k < n; k++) {
        const ms = createdMs - Math.floor((1 + rand() * 13) * DAY);
        if (ms < startMs) continue;
        const kind = weighted(rand, [["organic", 5], ["direct", 2], ["meta", 2]]);
        push(ms, URLS[kind](rand, uni, prog), "visit", kind === "organic" ? "https://www.google.com/" : "");
      }
    }

    // Acquisition (the lead is created by this submit).
    const acq = weighted(rand, [
      ["google_nonbrand", 32],
      ["meta", 22],
      ["organic", 18],
      ["google_brand", 10],
      ["influencer", 9],
      ["direct", 9],
    ]);
    push(createdMs, URLS[acq](rand, uni, prog), "lead_submit", acq === "organic" ? "https://www.google.com/" : "");

    // Day-by-day life of the lead.
    let wa = 0;
    let calls = 0;
    let emails = 0;
    let influencer = acq === "influencer" ? 1 : 0;
    let qualifiedMs = null;
    const horizon = 80;
    const callDay = rand() < 0.62 ? 1 + Math.floor(rand() * 3) : null;

    for (let d = 1; d <= horizon; d++) {
      const day = dayStart(createdMs) + d * DAY;
      if (day > endMs) break;
      const week = Math.ceil(d / 7);
      const fade = d > 45 ? 0.4 : 1;

      if (d === callDay && push(day + timeOfDay(), "", "call")) calls++;
      if (rand() < (highIntent ? 0.05 : 0.022) * fade && push(day + timeOfDay(), URLS.owned(rand, uni, prog, "whatsapp", week), "click")) wa++;
      if (rand() < (highIntent ? 0.022 : 0.01) * fade && push(day + timeOfDay(), URLS.owned(rand, uni, prog, "email", week), "click")) emails++;
      if (rand() < 0.004 * fade) push(day + timeOfDay(), URLS.owned(rand, uni, prog, "sms", week), "click");
      if (wa > 0 && rand() < 0.01 && push(day + timeOfDay(), "", "call")) calls++;

      // Re-submits by an existing lead.
      if (rand() < 0.008 * fade) push(day + timeOfDay(), URLS.google_nonbrand(rand, uni, pick(rand, PROGRAMS)), "lead_submit");
      if (rand() < 0.006 * fade) push(day + timeOfDay(), URLS.meta(rand, uni, prog), "lead_submit");
      if (rand() < 0.003 * fade && push(day + timeOfDay(), URLS.influencer(rand, uni), "lead_submit")) influencer++;
      if (rand() < 0.004 * fade) push(day + timeOfDay(), URLS.google_brand(rand, uni, prog), "lead_submit");

      const base = highIntent ? 0.011 : 0.0016;
      const lift = 1 + 0.55 * Math.min(wa, 4) + 0.7 * Math.min(calls, 2) + 0.25 * Math.min(emails, 3) + 0.9 * Math.min(influencer, 2);
      if (rand() < Math.min(0.5, base * lift * fade)) {
        qualifiedMs = day + timeOfDay();
        break;
      }
    }

    if (qualifiedMs !== null && qualifiedMs <= endMs) {
      // Intent shows up as a brand search right before qualifying.
      if (rand() < (highIntent ? 0.42 : 0.22)) {
        const ms = qualifiedMs - Math.floor((0.1 + rand() * 2) * DAY);
        if (ms > createdMs) push(ms, URLS.google_brand(rand, uni, prog), "lead_submit");
      }
    } else {
      qualifiedMs = null;
    }

    // After qualifying: follow-up calls and nurture drive enrolment.
    let enrolledMs = null;
    if (qualifiedMs !== null) {
      let postCalls = 0;
      let postWa = 0;
      let postEmail = 0;
      const qDay = dayStart(qualifiedMs);
      for (let d = 1; d <= 50; d++) {
        const day = qDay + d * DAY;
        if (day > endMs) break;
        const week = 10 + Math.ceil(d / 7);
        if (rand() < (d <= 7 ? 0.14 : 0.03) && push(day + timeOfDay(), "", "call")) postCalls++;
        if (rand() < (highIntent ? 0.045 : 0.02) && push(day + timeOfDay(), URLS.owned(rand, uni, prog, "whatsapp", week), "click")) postWa++;
        if (rand() < (highIntent ? 0.02 : 0.01) && push(day + timeOfDay(), URLS.owned(rand, uni, prog, "email", week), "click")) postEmail++;
        if (rand() < 0.004) push(day + timeOfDay(), URLS.owned(rand, uni, prog, "sms", week), "click");
        if (rand() < 0.003) push(day + timeOfDay(), URLS.meta(rand, uni, prog), "lead_submit");
        if (rand() < 0.003) push(day + timeOfDay(), URLS.google_nonbrand(rand, uni, prog), "lead_submit");

        const base = highIntent ? 0.0042 : 0.001;
        const lift = 1 + 0.6 * Math.min(postCalls, 3) + 0.45 * Math.min(postWa, 3) + 0.2 * Math.min(postEmail, 2) + 0.4 * Math.min(influencer, 2);
        if (rand() < Math.min(0.5, base * lift)) {
          enrolledMs = day + timeOfDay();
          break;
        }
      }
      if (enrolledMs !== null && rand() < (highIntent ? 0.35 : 0.2)) {
        const ms = enrolledMs - Math.floor((0.1 + rand() * 1.5) * DAY);
        if (ms > qualifiedMs) push(ms, URLS.google_brand(rand, uni, prog), "lead_submit");
      }
    }

    leads.push({
      lead_id: leadId,
      university: uni.toLowerCase(),
      created_at: toIST(createdMs),
      qualified_at: qualifiedMs === null ? "" : toIST(qualifiedMs),
      enrolled_at: enrolledMs === null ? "" : toIST(enrolledMs),
    });
  }

  touches.sort((a, b) => (a.lead_id === b.lead_id ? a.timestamp.localeCompare(b.timestamp) : a.lead_id.localeCompare(b.lead_id)));
  return { touches, leads, meta: { nLeads, seed, start, exportDate } };
}

// The journey from the discussion, with sample timestamps and anonymised URLs.
export const SAMPLE_JOURNEY = `2026-09-14 11:22, ${DOMAIN}/online-bca-lp?source=UnivA&media=IGAW-Search&campaign=S-Distance-BCA-HPK&utm_source=Google&utm_Medium=Search&utm_campaign=22500000001&utm_adgroup=184400000001&utm_term=&utm_device=m&match_type=a&gad_source=1&gad_campaignid=22500000001&gclid=EXAMPLEgclid0001
2026-10-03 20:47, ${DOMAIN}/influencer?source=UnivA&media=Instagram&campaign=CareerTalks
2026-11-08 09:15, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=S-Online-MBA-HPK-DM-AI-Max&utm_source=Google&utm_Medium=Search&utm_campaign=15600000001&utm_term=Best%20online%20mba%20affordable&utm_device=m&match_type=b&utm_gender={gender}&age={age}&gclid=EXAMPLEgclid0002
2026-11-08 09:31, ${DOMAIN}/online-mca-lp?source=UnivA&media=IGAW-Search&campaign=S-Online-MCA-LPK-LPExp&utm_Medium=Search&utm_adgroup=203500000001&utm_device=m&match_type=b&gad_campaignid=24400000001&gclid=EXAMPLEgclid0003
2026-11-19 22:40, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=S-Online-MBA-HPK-DM-AI-Max&utm_source=Google&utm_Medium=Search&utm_campaign=15600000001&utm_device=m&match_type=a&gclid=EXAMPLEgclid0004
2026-11-26 13:05, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=Search-Extension-Account&utm_source=Google&utm_Medium=Search&utm_campaign=23000000001&utm_term=Executive%20mba&utm_device=m&match_type=p&gbraid=EXAMPLEgbraid&gclid=EXAMPLEgclid0005`;
