// URL → touch. Turns a raw landing URL (plus optional referrer / touch type)
// into a source/medium/channel and a set of drill-down tags.
//
// Rules are checked in order and the first match wins, so the result is
// predictable and every touch records which rule mapped it.

export const CHANNELS = {
  google_cpc: { label: "Google Ads", group: "Paid" },
  google_cpc_brand: { label: "Google Ads · brand", group: "Paid" },
  google_cpc_nonbrand: { label: "Google Ads · non-brand", group: "Paid" },
  meta_paid_social: { label: "Meta Ads", group: "Paid" },
  instagram_influencer: { label: "Instagram influencer", group: "Paid" },
  google_organic: { label: "Organic search", group: "Organic" },
  social_organic: { label: "Organic social", group: "Organic" },
  direct: { label: "Direct", group: "Organic" },
  whatsapp: { label: "WhatsApp", group: "Owned" },
  email: { label: "Email", group: "Owned" },
  sms: { label: "SMS", group: "Owned" },
  referral: { label: "Referral sites", group: "Organic" },
  aggregator: { label: "Aggregator / API", group: "Other" },
  unmapped: { label: "Unmapped", group: "Other" },
  unknown: { label: "Unknown (capture failed)", group: "Other" },
};

export function channelLabel(id) {
  return CHANNELS[id]?.label ?? id;
}

const CLICK_IDS = ["gclid", "gbraid", "wbraid"];
const SEARCH_ENGINES = /(^|\.)(google|bing|yahoo|duckduckgo|ecosia|yandex)\./i;
const SOCIAL_SITES =
  /(^|\.)(instagram|facebook|fb|linkedin|youtube|t|twitter|x|reddit)\.(com|co)$/i;
const OWNED_SOURCES = new Set(["whatsapp", "email", "sms"]);
const PAID_SEARCH_MEDIA = new Set([
  "cpc",
  "ppc",
  "search",
  "paid",
  "paid_search",
  "paidsearch",
]);
const META_SOURCES = new Set(["facebook", "fb", "meta", "instagram", "ig"]);
const META_PAID_MEDIA = new Set([
  "paid_social",
  "paidsocial",
  "paid",
  "cpc",
  "social_paid",
  "cpm",
]);
// Lead aggregators and API partners. They send leads without UTMs.
const AGGREGATORS = /^(internshala|opj_wp_leads|blackboard|shiksha|collegedunia|collegevidya|careers360)/i;
// What the capture stores when a lead arrives with no UTMs (PRD §4).
const NO_UTM = "no utm parameters available";
// fbclid values start like this; other click IDs are treated as Google.
const FB_CLICK_ID = /^(IwAR|IwZX|IwY|IwZ|IwA)/;

const PROGRAM = /(?:^|[-/_])(mba|bba|bca|mca|mcom|bcom|msc|bsc|ma|ba)(?=$|[-/_])/i;

// Lower-case every parameter name (utm_Medium → utm_medium) and drop values
// that are unfilled template placeholders such as {gender}.
export function readParams(url) {
  const params = {};
  for (const [rawKey, rawValue] of url.searchParams) {
    const key = rawKey.toLowerCase();
    const value = rawValue.trim();
    if (value === "" || /^\{.*\}$/.test(value)) continue;
    if (!(key in params)) params[key] = value;
  }
  return params;
}

function safeUrl(raw) {
  if (!raw) return null;
  try {
    return new URL(raw.trim());
  } catch {
    try {
      return new URL("https://" + raw.trim());
    } catch {
      return null;
    }
  }
}

function hostOf(raw) {
  const u = safeUrl(raw);
  return u ? u.hostname.replace(/^www\./, "") : null;
}

function result(source, medium, channel, rule) {
  return { source, medium, channel, rule };
}

// Returns { source, medium, channel, rule } for one touch.
function mapChannel(params, { referrer, noUtm }) {
  const clickId = CLICK_IDS.find((k) => params[k]);
  if (clickId) {
    return result("google", "cpc", "google_cpc", `${clickId} present`);
  }

  const src = params.utm_source?.toLowerCase() ?? null;
  const med = params.utm_medium?.toLowerCase() ?? null;

  if (src === "direct") {
    return result("direct", "none", "direct", "source = direct");
  }
  if ((src && AGGREGATORS.test(src)) || (params.media && AGGREGATORS.test(params.media))) {
    return result(src ?? params.media.toLowerCase(), med ?? "partner", "aggregator", "aggregator / API partner");
  }

  if (src && OWNED_SOURCES.has(src)) {
    return result(src, "reengagement", src, "utm_source is an owned channel");
  }
  if (med === "influencer") {
    return result(src ?? "instagram", "influencer", "instagram_influencer", "utm_medium = influencer");
  }
  if (med && PAID_SEARCH_MEDIA.has(med) && (src === null || src === "google")) {
    return result("google", "cpc", "google_cpc", "utm_medium is paid search");
  }
  if (src && META_SOURCES.has(src) && med && META_PAID_MEDIA.has(med)) {
    return result("meta", "paid_social", "meta_paid_social", "utm_source/medium = Meta paid");
  }
  if (med === "organic") {
    return result(src ?? "google", "organic", "google_organic", "utm_medium = organic");
  }

  const media = params.media?.toLowerCase() ?? null;
  if (media) {
    if (media.includes("search")) {
      return result("google", "cpc", "google_cpc", `media = ${params.media}`);
    }
    if (media.includes("instagram") || media.includes("influencer")) {
      return result("instagram", "influencer", "instagram_influencer", `media = ${params.media}`);
    }
    if (media.includes("facebook") || media.includes("meta")) {
      return result("meta", "paid_social", "meta_paid_social", `media = ${params.media}`);
    }
    if (OWNED_SOURCES.has(media)) {
      return result(media, "reengagement", media, `media = ${params.media}`);
    }
  }

  if (params.fbclid) {
    return result("meta", "paid_social", "meta_paid_social", "fbclid present");
  }

  const refHost = hostOf(referrer);
  if (refHost) {
    if (SEARCH_ENGINES.test("." + refHost)) {
      return result(refHost.split(".")[0], "organic", "google_organic", `referrer = ${refHost}`);
    }
    if (SOCIAL_SITES.test(refHost)) {
      return result(refHost.split(".")[0], "social", "social_organic", `referrer = ${refHost}`);
    }
  }

  if (noUtm && !refHost) {
    return result("none", "none", "aggregator", "no utm parameters available");
  }

  const hasTracking = Object.keys(params).some(
    (k) => k.startsWith("utm_") || k === "media" || k === "campaign",
  );
  if (!hasTracking && !refHost) {
    return result("direct", "none", "direct", "no parameters, no referrer");
  }
  if (!hasTracking && refHost) {
    return result(refHost.split(".")[0], "referral", "referral", `referrer = ${refHost}`);
  }

  return result(src ?? media ?? "unknown", med ?? "unknown", "unmapped", "no rule matched");
}

// Full parse of one enquiry.
//   raw:      the landing URL (reference_url)
//   options:  { referrer, utm: { source, medium, campaign, content, term },
//               clickId, splitBrand, brandPattern }
// `utm` and `clickId` are the touch-history columns from the AR PRD; when
// present they override what the URL says.
export function parseTouch(raw, options = {}) {
  const url = safeUrl(raw);
  const params = url ? readParams(url) : {};

  const utm = options.utm ?? {};
  let noUtm = false;
  for (const k of ["source", "medium", "campaign", "content", "term"]) {
    const v = (utm[k] ?? "").trim();
    if (v === "") continue;
    if (v.toLowerCase() === NO_UTM) {
      noUtm = true;
      continue;
    }
    params[`utm_${k}`] = v;
  }
  const clickId = (options.clickId ?? "").trim();
  if (clickId && !CLICK_IDS.some((k) => params[k]) && !params.fbclid) {
    params[FB_CLICK_ID.test(clickId) ? "fbclid" : "gclid"] = clickId;
  }
  // OTP status used to be written into `media` (PRD §1.1); it is not a channel.
  if (params.media && /^otp/i.test(params.media)) delete params.media;

  // Unknown = the capture failed: nothing at all was recorded (PRD §4).
  const nothing = !url && !(options.referrer ?? "").trim() && !noUtm && !Object.keys(params).length;
  const mapped = nothing
    ? result("unknown", "unknown", "unknown", "capture failed: nothing recorded")
    : mapChannel(params, { referrer: options.referrer, noUtm });

  const campaignName = params.campaign ?? null;
  const utmCampaign = params.utm_campaign ?? null;
  const campaignId =
    (utmCampaign && /^\d+$/.test(utmCampaign) ? utmCampaign : null) ??
    params.gad_campaignid ??
    null;
  const campaign =
    campaignName ?? (utmCampaign && !/^\d+$/.test(utmCampaign) ? utmCampaign : null);

  const path = url ? url.pathname : null;
  const programMatch = path ? path.match(PROGRAM) : null;

  const tags = {
    campaign,
    campaign_id: campaignId,
    adgroup: params.utm_adgroup ?? null,
    keyword: params.utm_term ?? null,
    match_type: params.match_type ?? null,
    device: params.utm_device ?? null,
    content: params.utm_content ?? null,
    landing_page: path,
    program: programMatch ? programMatch[1].toUpperCase() : null,
  };

  let channel = mapped.channel;
  if (channel === "google_cpc" && options.splitBrand) {
    const pattern = options.brandPattern ?? /brand/i;
    channel = pattern.test(campaign ?? "") ? "google_cpc_brand" : "google_cpc_nonbrand";
  }

  return {
    source: mapped.source,
    medium: mapped.medium,
    channel,
    rule: mapped.rule,
    tags,
    gclid: params.gclid ?? null,
    // Internal `source` param carries the university, not the traffic source.
    university: params.source ? params.source.toLowerCase() : url ? url.hostname.replace(/^www\./, "") : null,
  };
}
