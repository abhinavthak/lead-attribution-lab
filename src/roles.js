// Channel roles: what each channel is good at in the funnel.
//
//   Discovery      the enquiry that created the lead (lead type New)
//   Re-engagement  enquiries from leads we already had (Re-inquired,
//                  Reinitiated, Re-enabled, and Reset as a win-back);
//                  duplicates within 72 hours are not re-engagements
//   Enrolment      Markov's share of enrolments, plus last-enquiry share
//
// Each role is shown as the channel's share of that role and an index:
// role share ÷ the channel's share of all enquiries × 100. Over 100 means
// the channel does more of that job than its overall volume suggests.
// Quality: how often the leads it discovered, or the journeys it
// re-engaged, went on to enrol (mature journeys only).

const RETURN_TYPES = new Set(["reinquired", "reinitiated", "reenabled", "reset"]);
const SKIP = new Set(["unknown"]);
export const MIN_FOR_RATE = 30;
export const ROLES = [
  { id: "discovery", label: "Discovery", short: "Finds new leads" },
  { id: "reengagement", label: "Re-engagement", short: "Brings leads back" },
  { id: "enrolment", label: "Enrolment", short: "Drives enrolment" },
];

export function computeRoles({ byLead, journeys, credit, totalConversions }) {
  const enquiries = {};
  const discovered = {};
  const returns = {};
  const winbacks = {};
  let total = 0;
  let totalNew = 0;
  let totalReturns = 0;

  for (const list of byLead.values()) {
    for (const t of list) {
      if (SKIP.has(t.channel)) continue;
      enquiries[t.channel] = (enquiries[t.channel] ?? 0) + 1;
      total++;
      if (t.label === "new") {
        discovered[t.channel] = (discovered[t.channel] ?? 0) + 1;
        totalNew++;
      } else if (RETURN_TYPES.has(t.label)) {
        returns[t.channel] = (returns[t.channel] ?? 0) + 1;
        totalReturns++;
        if (t.label === "reset") winbacks[t.channel] = (winbacks[t.channel] ?? 0) + 1;
      }
    }
  }

  // Quality, on mature journeys only (the same ones the models use).
  const discoveredLeads = {};
  const discoveredEnrolled = {};
  const reengagedJourneys = {};
  const reengagedEnrolled = {};
  for (const j of journeys) {
    if (j.journeyNo === 0 && j.touches[0]?.label === "new") {
      const c = j.touches[0].channel;
      discoveredLeads[c] = (discoveredLeads[c] ?? 0) + 1;
      if (j.converted) discoveredEnrolled[c] = (discoveredEnrolled[c] ?? 0) + 1;
    }
    // A journey counts once per channel that re-engaged it.
    const seen = new Set(j.touches.filter((t) => RETURN_TYPES.has(t.label)).map((t) => t.channel));
    for (const c of seen) {
      reengagedJourneys[c] = (reengagedJourneys[c] ?? 0) + 1;
      if (j.converted) reengagedEnrolled[c] = (reengagedEnrolled[c] ?? 0) + 1;
    }
  }

  const share = (n, d) => (d > 0 ? n / d : 0);
  const channels = Object.keys(enquiries).sort((a, b) => enquiries[b] - enquiries[a]);
  const rows = channels.map((c) => {
    const volume = share(enquiries[c], total);
    const discovery = share(discovered[c] ?? 0, totalNew);
    const reengagement = share(returns[c] ?? 0, totalReturns);
    const enrolment = share(credit.markov[c] ?? 0, totalConversions);
    const lastTouch = share(credit.last[c] ?? 0, totalConversions);
    const idx = (s) => (volume > 0 ? (s / volume) * 100 : 0);
    const dl = discoveredLeads[c] ?? 0;
    const rj = reengagedJourneys[c] ?? 0;
    const row = {
      channel: c,
      enquiries: enquiries[c],
      volume,
      newLeads: discovered[c] ?? 0,
      returns: returns[c] ?? 0,
      winbacks: winbacks[c] ?? 0,
      discovery,
      reengagement,
      enrolment,
      lastTouch,
      index: { discovery: idx(discovery), reengagement: idx(reengagement), enrolment: idx(enrolment) },
      discoveryRate: dl >= MIN_FOR_RATE ? share(discoveredEnrolled[c] ?? 0, dl) : null,
      discoveryLeads: dl,
      reengagementRate: rj >= MIN_FOR_RATE ? share(reengagedEnrolled[c] ?? 0, rj) : null,
      reengagedJourneys: rj,
    };
    // Best at = the role with the highest index, if it clearly stands out.
    const ranked = ROLES.map((r) => ({ id: r.id, v: row.index[r.id] })).sort((a, b) => b.v - a.v);
    row.bestAt = ranked[0].v >= 110 ? ranked[0].id : null;
    return row;
  });

  // Overall rates, to judge each channel's quality against.
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return {
    rows,
    totals: { enquiries: total, newLeads: totalNew, returns: totalReturns, conversions: totalConversions },
    avgDiscoveryRate: share(sum(discoveredEnrolled), sum(discoveredLeads)),
    avgReengagementRate: share(sum(reengagedEnrolled), sum(reengagedJourneys)),
  };
}

// Top channels for one role, by share.
export function topFor(roles, role, n = 3) {
  return [...roles.rows].filter((r) => r[role] > 0).sort((a, b) => b[role] - a[role]).slice(0, n);
}
