// "Channel roles" tab: which channels are best for discovery, re-engagement
// and enrolment, with quality and (when spend is entered) cost per role.

import { channelLabel } from "./parse.js";
import { ROLES, MIN_FOR_RATE, topFor } from "./roles.js";
import { getSpend, spendIsSample } from "./budget.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pct = (v, d = 0) => `${(v * 100).toFixed(d)}%`;
const rupees = (v) => `₹${Math.round(v).toLocaleString("en-IN")}`;
const num = (v) => Math.round(v).toLocaleString("en-IN");

const ROLE_BADGE = { discovery: "badge-purple", reengagement: "badge-blue", enrolment: "badge-green" };

function roleBadge(id) {
  if (!id) return `<span class="badge badge-grey">Balanced</span>`;
  const r = ROLES.find((x) => x.id === id);
  return `<span class="badge ${ROLE_BADGE[id]}">${r.label}</span>`;
}

// Index cell: share, a bar for the index, and a word so meaning isn't colour-only.
function indexCell(share, index, rate = undefined) {
  const word = index >= 120 ? "Strong" : index <= 80 ? "Weak" : "Average";
  const cls = index >= 120 ? "ri-strong" : index <= 80 ? "ri-weak" : "ri-avg";
  const w = Math.min(100, Math.round(index / 3));
  return `<td class="ri ${cls}"><div class="ri-top"><b>${pct(share)}</b><span>${word}</span></div><div class="ri-bar"><i style="width:${w}%"></i><em style="left:${100 / 3}%"></em></div><small>index ${Math.round(index)}${rate === undefined ? "" : rate === null ? " · too few to rate" : ` · <b>${pct(rate, 1)}</b> enrol`}</small></td>`;
}

export function renderRoles(el, r) {
  const roles = r.roles;
  const top = {
    discovery: topFor(roles, "discovery"),
    reengagement: topFor(roles, "reengagement"),
    enrolment: topFor(roles, "enrolment"),
  };
  const bestQuality = (key) =>
    [...roles.rows].filter((x) => x[key] !== null).sort((a, b) => b[key] - a[key])[0] ?? null;
  const bestDisc = bestQuality("discoveryRate");
  const bestReeng = bestQuality("reengagementRate");
  const closer = [...roles.rows].sort((a, b) => b.lastTouch - b.enrolment - (a.lastTouch - a.enrolment))[0];

  const card = (role, title, lede, items, metric, quality) => `
    <section class="card role-card role-${role}">
      <div class="eyebrow">${title}</div>
      <p class="small muted" style="margin:4px 0 12px">${lede}</p>
      <ol class="role-top">${items
        .map((x) => `<li><span>${esc(channelLabel(x.channel))}</span><b>${metric(x)}</b></li>`)
        .join("")}</ol>
      ${quality}
    </section>`;

  const spend = getSpend();
  const sample = spendIsSample();
  const costRows = roles.rows
    .filter((x) => (spend[x.channel] ?? 0) > 0)
    .map((x) => {
      const s = spend[x.channel];
      const cell = (n) => (n >= 1 ? rupees(s / n) : "—");
      return `<tr><td>${esc(channelLabel(x.channel))}</td><td>${roleBadge(x.bestAt)}</td><td class="num nowrap">${cell(x.newLeads)}</td><td class="num nowrap">${cell(x.returns)}</td><td class="num nowrap">${cell(r.credit.markov[x.channel] ?? 0)}</td></tr>`;
    })
    .join("");

  el.innerHTML = `
  <section class="card">
    <div class="eyebrow">For marketing managers</div>
    <h1 class="ex-title" style="font-size:28px">What each channel is good at</h1>
    <p class="ex-lede" style="font-size:16px">Channels do different jobs. Some find new people, some bring back leads you already have, and some drive the enrolment. Judge each one on the job it does.</p>
    <div class="role-defs">
      <div><span class="badge badge-purple">Discovery</span><p>The enquiry that <b>created the lead</b> (lead type New).</p></div>
      <div><span class="badge badge-blue">Re-engagement</span><p>Enquiries from <b>leads we already had</b>: Re-inquired, Reinitiated, Re-enabled, and Reset as a win-back. Duplicates within 72 hours don't count.</p></div>
      <div><span class="badge badge-green">Enrolment</span><p>The channel's <b>share of enrolments</b> on Markov.</p></div>
    </div>
  </section>

  <div class="grid-3">
    ${card(
      "discovery",
      "Discovery · biggest sources",
      `Share of the ${num(roles.totals.newLeads)} new leads.`,
      top.discovery,
      (x) => pct(x.discovery),
      bestDisc
        ? `<div class="role-q"><b>${esc(channelLabel(bestDisc.channel))}</b> finds the leads most likely to enrol: <b>${pct(bestDisc.discoveryRate, 1)}</b> vs ${pct(roles.avgDiscoveryRate, 1)} on average.</div>`
        : "",
    )}
    ${card(
      "reengagement",
      "Re-engagement · biggest sources",
      `Share of the ${num(roles.totals.returns)} returns from existing leads.`,
      top.reengagement,
      (x) => pct(x.reengagement),
      bestReeng
        ? `<div class="role-q">Journeys brought back by <b>${esc(channelLabel(bestReeng.channel))}</b> enrol most often: <b>${pct(bestReeng.reengagementRate, 1)}</b> vs ${pct(roles.avgReengagementRate, 1)} on average.</div>`
        : "",
    )}
    ${card(
      "enrolment",
      "Enrolment · biggest drivers",
      `Share of the ${num(roles.totals.conversions)} enrolments (Markov).`,
      top.enrolment,
      (x) => pct(x.enrolment),
      closer && closer.lastTouch - closer.enrolment > 0.02
        ? `<div class="role-q"><b>${esc(channelLabel(closer.channel))}</b> is the last enquiry before enrolment more often than it drives it: <b>${pct(closer.lastTouch)}</b> on last touch vs ${pct(closer.enrolment)} on Markov.</div>`
        : "",
    )}
  </div>

  <section class="card">
    <div class="card-head"><div><h2>Role map</h2><p>Each channel's share of each job, and an index: share of the job ÷ share of all enquiries × 100. Over 120 means it does much more of that job than its volume suggests.</p></div></div>
    <div class="table-wrap"><table class="role-table">
      <thead><tr><th>Channel</th><th>Best at</th><th class="num">Enquiries</th><th>Discovery</th><th>Re-engagement</th><th>Enrolment (Markov)</th></tr></thead>
      <tbody>${roles.rows
        .map(
          (x) => `<tr><td class="nowrap">${esc(channelLabel(x.channel))}</td><td>${roleBadge(x.bestAt)}</td><td class="num">${num(x.enquiries)}</td>
          ${indexCell(x.discovery, x.index.discovery, x.newLeads ? x.discoveryRate : undefined)}${indexCell(x.reengagement, x.index.reengagement, x.returns ? x.reengagementRate : undefined)}${indexCell(x.enrolment, x.index.enrolment)}</tr>`,
        )
        .join("")}</tbody>
    </table></div>
    <p class="small muted" style="margin-top:8px">“Enrol” under Discovery is the share of leads the channel found that went on to enrol; under Re-engagement, the share of journeys it brought back that enrolled. Enrolment rates use journeys old enough to have enrolled, and need at least ${MIN_FOR_RATE} leads or journeys. Averages: ${pct(roles.avgDiscoveryRate, 1)} of discovered leads enrol; ${pct(roles.avgReengagementRate, 1)} of re-engaged journeys enrol.</p>
  </section>

  <section class="card">
    <div class="card-head">
      <div><h2>Cost per job</h2><p>Spend from the Budget planner divided by what each channel delivers in each role.</p></div>
      <div class="btn-row"><span class="badge ${sample ? "badge-grey" : "badge-blue"}">${sample ? "Sample spend" : "Your spend"}</span><a class="btn btn-tertiary" href="#budget" data-goto="budget">Edit spend</a></div>
    </div>
    ${
      costRows
        ? `<div class="table-wrap"><table><thead><tr><th>Channel</th><th>Best at</th><th class="num">Cost per new lead</th><th class="num">Cost per re-engagement</th><th class="num">Cost per enrolment (Markov)</th></tr></thead><tbody>${costRows}</tbody></table></div>
           <p class="small muted" style="margin-top:8px">Compare channels on the cost of the job they're best at: a discovery channel on cost per new lead, a re-engagement channel on cost per re-engagement.</p>`
        : `<p class="muted">Enter spend in the Budget planner to see cost per job.</p>`
    }
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>How to use it</h2>
      <ul class="ex-list">
        <li><b>Discovery channels</b>: grow them on cost per new lead, but check that their leads enrol. Cheap leads that never enrol are not cheap.</li>
        <li><b>Re-engagement channels</b>: they work on leads you already paid for. Invest in coverage, timing and templates, and tag every link so returns are counted.</li>
        <li><b>Enrolment</b>: protect what drives it on Markov. A channel that is mostly the last enquiry (often brand search) may be catching demand others created, so test cuts with a holdout.</li>
        <li><b>Balanced channels</b> do a bit of everything; judge them on cost per enrolment.</li>
      </ul>
    </section>
    <section class="card">
      <h2>Read with care</h2>
      <ul class="ex-list">
        <li><b>Discovery starts at release.</b> With no backfill, a lead created before release is treated as New on its first enquiry after release.</li>
        <li><b>Re-engagement only counts when it leads to an enquiry.</b> A message that was read but not acted on can't be seen.</li>
        <li><b>Enrolment rates show association, not cause.</b> Better leads may simply come through some channels.</li>
      </ul>
    </section>
  </div>`;
}
