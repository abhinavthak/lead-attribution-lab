// Synthetic lead journeys, shaped like a real enquiry export.
//
// Rows follow the touch-history table in the AR report PRD. Enquiries are lead
// form submissions with their landing URL; there is no click or visit data, so
// a WhatsApp or email message only appears when the lead follows its link and
// submits the enquiry form again. Calls are logged too but are not enquiries.
//
// The generator has a known "truth" so the models have something to find:
//  - WhatsApp and email re-enquiries and influencer enquiries raise the
//    daily chance a lead qualifies (they cause qualification);
//  - high-intent leads often search the brand name just before qualifying
//    (brand search follows intent, it barely causes anything) — the pattern
//    that makes last touch over-credit paid search;
//  - after qualifying, WhatsApp and email re-enquiries raise the chance of
//    enrolling; a brand search often comes right before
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

const NO_UTM = "no utm parameters available";
const STATES = ["Maharashtra", "Karnataka", "Delhi", "Uttar Pradesh", "Tamil Nadu", "Telangana", "Gujarat", "West Bengal", "Rajasthan", "Punjab"];

// One touch-history row (AR PRD §3), built the way the capture would build it
// from the landing URL. The capture reads parameters case-sensitively, so a
// URL with `utm_Medium` leaves `medium` blank; the parser recovers it from
// `reference_url`.
function enquiryRow(leadId, ms, url, referrer, state) {
  const u = new URL(url);
  const get = (k) => u.searchParams.get(k) ?? "";
  const hasUtm = [...u.searchParams.keys()].some((k) => k.startsWith("utm_"));
  const direct = !hasUtm && !get("gclid") && !get("fbclid") && !referrer && !get("media");
  const utm = (k) => (direct ? (k === "source" ? "direct" : NO_UTM) : hasUtm ? get(`utm_${k}`) : NO_UTM);
  return {
    lead_id: leadId,
    touch_ts: toIST(ms),
    touch_type: "Enquiry",
    source: utm("source"),
    medium: utm("medium"),
    campaign: utm("campaign"),
    content: utm("content"),
    term: utm("term"),
    reference_url: url,
    referrer_domain: referrer ? new URL(referrer).hostname.replace(/^www\./, "") : "",
    click_id: get("gclid") || get("gbraid") || get("fbclid"),
    ip_state: state,
  };
}

const blankRow = (leadId, ms, touchType, state) => ({
  lead_id: leadId, touch_ts: toIST(ms), touch_type: touchType,
  source: "", medium: "", campaign: "", content: "", term: "",
  reference_url: "", referrer_domain: "", click_id: "", ip_state: state,
});

export const TOUCH_COLUMNS = ["lead_id", "touch_ts", "touch_type", "source", "medium", "campaign", "content", "term", "reference_url", "referrer_domain", "click_id", "ip_state"];
export const LEAD_COLUMNS = ["lead_id", "university", "created_at", "enrolled_at"];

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
  const timeOfDay = () => (8 + rand() * 14) * 60 * 60 * 1000;
  const dayStart = (ms) => ms - ((ms + 330 * 60 * 1000) % DAY);

  for (let i = 0; i < nLeads; i++) {
    const leadId = `L-${String(10001 + i)}`;
    const uni = pick(rand, UNIVERSITIES);
    const prog = weighted(rand, [["mba", 5], ["bca", 2], ["mca", 2], ["bba", 1]]);
    const state = pick(rand, STATES);
    const highIntent = rand() < 0.28;
    const createdMs = startMs + Math.floor(rand() * (endMs - startMs - 3 * DAY));
    let lastMs = createdMs;

    // Record an enquiry from one of the URL builders. 1% of captures fail
    // (Unknown); aggregator leads arrive with no URL and no UTMs.
    const enquire = (ms, kind, ...args) => {
      if (ms > endMs) return false;
      lastMs = Math.max(lastMs, ms);
      if (rand() < 0.01) {
        touches.push(blankRow(leadId, ms, "Enquiry", state));
        return true;
      }
      if (kind === "aggregator") {
        touches.push({ ...blankRow(leadId, ms, "Enquiry", state), source: NO_UTM, medium: NO_UTM, campaign: NO_UTM, content: NO_UTM, term: NO_UTM });
        return true;
      }
      const referrer = kind === "organic" ? "https://www.google.com/" : "";
      touches.push(enquiryRow(leadId, ms, URLS[kind](rand, uni, prog, ...args), referrer, state));
      return true;
    };

    // One journey: daily chances of nurture and paid re-enquiries until the
    // lead qualifies, then until it enrols. Returns the enrolment time or null.
    const journey = (fromMs, boost, influencer0) => {
      let wa = 0;
      let emails = 0;
      let influencer = influencer0;
      let qualifiedMs = null;
      for (let d = 1; d <= 80; d++) {
        const day = dayStart(fromMs) + d * DAY;
        if (day > endMs) return null;
        const week = Math.ceil(d / 7);
        const fade = d > 45 ? 0.4 : 1;
        if (rand() < (highIntent ? 0.011 : 0.002) * fade && enquire(day + timeOfDay(), "owned", "whatsapp", week)) wa++;
        if (rand() < (highIntent ? 0.0045 : 0.001) * fade && enquire(day + timeOfDay(), "owned", "email", week)) emails++;
        if (rand() < 0.0008 * fade) enquire(day + timeOfDay(), "owned", "sms", week);
        if (rand() < 0.0015 * fade) enquire(day + timeOfDay(), "google_nonbrand");
        if (rand() < 0.0012 * fade) enquire(day + timeOfDay(), "meta");
        if (rand() < 0.001 * fade && enquire(day + timeOfDay(), "influencer")) influencer++;
        if (rand() < 0.001 * fade) enquire(day + timeOfDay(), "google_brand");
        const base = (highIntent ? 0.017 : 0.0026) * boost;
        const lift = 1 + 1.1 * Math.min(wa, 3) + 0.5 * Math.min(emails, 2) + 0.9 * Math.min(influencer, 2);
        if (rand() < Math.min(0.5, base * lift * fade)) {
          qualifiedMs = day + timeOfDay();
          break;
        }
      }
      if (qualifiedMs === null || qualifiedMs > endMs) return null;
      // Intent shows up as a brand search right before qualifying.
      if (rand() < (highIntent ? 0.3 : 0.15)) enquire(qualifiedMs - Math.floor((0.1 + rand() * 2) * DAY), "google_brand");

      let postWa = 0;
      let postEmail = 0;
      for (let d = 1; d <= 50; d++) {
        const day = dayStart(qualifiedMs) + d * DAY;
        if (day > endMs) return null;
        const week = 10 + Math.ceil(d / 7);
        if (rand() < (highIntent ? 0.012 : 0.004) && enquire(day + timeOfDay(), "owned", "whatsapp", week)) postWa++;
        if (rand() < (highIntent ? 0.005 : 0.002) && enquire(day + timeOfDay(), "owned", "email", week)) postEmail++;
        if (rand() < 0.0008) enquire(day + timeOfDay(), "owned", "sms", week);
        if (rand() < 0.001) enquire(day + timeOfDay(), "meta");
        if (rand() < 0.001) enquire(day + timeOfDay(), "google_nonbrand");
        const base = highIntent ? 0.0075 : 0.0018;
        const lift = 1 + 1.0 * Math.min(postWa, 2) + 0.4 * Math.min(postEmail, 2) + 0.4 * Math.min(influencer, 2);
        if (rand() < Math.min(0.5, base * lift)) {
          const enrolledMs = day + timeOfDay();
          if (rand() < (highIntent ? 0.3 : 0.15)) enquire(enrolledMs - Math.floor((0.1 + rand() * 1.5) * DAY), "google_brand");
          return enrolledMs;
        }
      }
      return null;
    };

    // First enquiry creates the lead.
    const acq = weighted(rand, [
      ["google_nonbrand", 30], ["meta", 21], ["organic", 17], ["google_brand", 9],
      ["influencer", 8], ["direct", 8], ["aggregator", 7],
    ]);
    enquire(createdMs, acq);
    // Some leads submit again within hours from another ad: a Duplicate.
    if (rand() < 0.07) enquire(createdMs + Math.floor((0.3 + rand() * 40) * 60 * 60 * 1000), pick(rand, ["google_nonbrand", "meta", "google_brand"]));
    // Sales calls are logged in the touch history but are not enquiries.
    if (rand() < 0.55) touches.push(blankRow(leadId, createdMs + Math.floor((1 + rand() * 2) * DAY), "Call", state));

    let enrolledMs = journey(createdMs, 1, acq === "influencer" ? 1 : 0);

    // Leads that went quiet sometimes come back after 91+ days: a Reset,
    // which starts a new journey.
    if (enrolledMs === null && rand() < 0.16) {
      const backMs = lastMs + Math.floor((92 + rand() * 70) * DAY);
      const kind = weighted(rand, [["google_nonbrand", 4], ["meta", 3], ["organic", 2], ["google_brand", 2], ["direct", 1]]);
      if (enquire(backMs, kind)) enrolledMs = journey(backMs, 1.3, 0);
    }

    leads.push({
      lead_id: leadId,
      university: uni.toLowerCase(),
      created_at: toIST(createdMs),
      enrolled_at: enrolledMs === null || enrolledMs > endMs ? "" : toIST(enrolledMs),
    });
  }

  touches.sort((a, b) => (a.lead_id === b.lead_id ? a.touch_ts.localeCompare(b.touch_ts) : a.lead_id.localeCompare(b.lead_id)));
  return { touches, leads, meta: { nLeads, seed, start, exportDate } };
}

// The journey from the discussion, with sample timestamps and anonymised URLs.
export const SAMPLE_JOURNEY = `2026-09-14 11:22, ${DOMAIN}/online-bca-lp?source=UnivA&media=IGAW-Search&campaign=S-Distance-BCA-HPK&utm_source=Google&utm_Medium=Search&utm_campaign=22500000001&utm_adgroup=184400000001&utm_term=&utm_device=m&match_type=a&gad_source=1&gad_campaignid=22500000001&gclid=EXAMPLEgclid0001
2026-10-03 20:47, ${DOMAIN}/influencer?source=UnivA&media=Instagram&campaign=CareerTalks
2026-11-08 09:15, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=S-Online-MBA-HPK-DM-AI-Max&utm_source=Google&utm_Medium=Search&utm_campaign=15600000001&utm_term=Best%20online%20mba%20affordable&utm_device=m&match_type=b&utm_gender={gender}&age={age}&gclid=EXAMPLEgclid0002
2026-11-08 09:31, ${DOMAIN}/online-mca-lp?source=UnivA&media=IGAW-Search&campaign=S-Online-MCA-LPK-LPExp&utm_Medium=Search&utm_adgroup=203500000001&utm_device=m&match_type=b&gad_campaignid=24400000001&gclid=EXAMPLEgclid0003
2026-11-19 22:40, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=S-Online-MBA-HPK-DM-AI-Max&utm_source=Google&utm_Medium=Search&utm_campaign=15600000001&utm_device=m&match_type=a&gclid=EXAMPLEgclid0004
2026-11-26 13:05, ${DOMAIN}/online-mba-lp-2?source=UnivA&media=IGAW-Search&campaign=Search-Extension-Account&utm_source=Google&utm_Medium=Search&utm_campaign=23000000001&utm_term=Executive%20mba&utm_device=m&match_type=p&gbraid=EXAMPLEgbraid&gclid=EXAMPLEgclid0005`;
