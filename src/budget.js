// Budget planner tab: turns enrolment credit into cost per enrolment so a
// marketing manager can decide where to scale, hold or test.
//
// Spend isn't in the touch history, so it's entered here (prefilled with
// made-up sample figures). It is kept in this browser only.

import { channelLabel } from "./parse.js";
import { groupedBarChart } from "./charts.js";
import { stabilityCheck } from "./stability.js";

// Made-up spend for the sample period, in rupees.
const SAMPLE_SPEND = {
  google_cpc: 4200000,
  google_cpc_brand: 1200000,
  google_cpc_nonbrand: 3000000,
  meta_paid_social: 2800000,
  instagram_influencer: 900000,
  aggregator: 600000,
  whatsapp: 120000,
  email: 40000,
  sms: 30000,
};
// Owned channels: spend is a platform cost, and their reach is capped by the
// leads we already have, so more budget doesn't buy more of them. They are
// shown, but kept out of averages, actions and the what-if.
const OWNED = new Set(["whatsapp", "email", "sms"]);
// Channels with no media cost.
const NO_SPEND = new Set(["google_organic", "social_organic", "direct", "referral", "unknown", "unmapped"]);
const STORAGE_KEY = "budget-spend-v1";
const MODELS = [
  { id: "markov", label: "Markov" },
  { id: "first", label: "First touch" },
  { id: "last", label: "Last touch" },
  { id: "ushaped", label: "U-shaped" },
];

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rupees = (v) => `₹${Math.round(v).toLocaleString("en-IN")}`;
const compact = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(1)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(1)} L` : v >= 1e3 ? `₹${(v / 1e3).toFixed(0)}K` : rupees(v));
const num = (v, d = 0) => v.toLocaleString("en-IN", { maximumFractionDigits: d, minimumFractionDigits: d });

let spend = null; // { channel: rupees }
let usingSample = true;
let lastResult = null;

function loadSpend() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved && typeof saved === "object") {
      spend = saved;
      usingSample = false;
      return;
    }
  } catch {
    // storage unavailable or corrupt: fall back to the sample figures
  }
  spend = { ...SAMPLE_SPEND };
  usingSample = true;
}

// Shared with the Channel roles tab.
export function getSpend() {
  if (spend === null) loadSpend();
  return spend;
}
export function spendIsSample() {
  if (spend === null) loadSpend();
  return usingSample;
}

function saveSpend() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(spend));
  } catch {
    // storage unavailable: figures still apply for this visit
  }
}

function spendChannels(r) {
  return r.channels.filter((c) => !NO_SPEND.has(c));
}
const isPaidMedia = (c) => !OWNED.has(c);

// Cost per enrolment and the suggested action for each channel with spend.
function analyse(r, leadModel) {
  const rows = spendChannels(r)
    .map((c) => {
      const s = spend[c] ?? 0;
      const credit = Object.fromEntries(MODELS.map((m) => [m.id, r.credit[m.id][c] ?? 0]));
      const cpe = Object.fromEntries(MODELS.map((m) => [m.id, credit[m.id] > 0 ? s / credit[m.id] : null]));
      return { channel: c, spend: s, credit, cpe };
    })
    .filter((row) => row.spend > 0);

  const paid = rows.filter((row) => isPaidMedia(row.channel));
  const owned = rows.filter((row) => !isPaidMedia(row.channel));
  const totalSpend = paid.reduce((a, row) => a + row.spend, 0);
  const totalEnrol = paid.reduce((a, row) => a + row.credit[leadModel], 0);
  const blended = totalEnrol > 0 ? totalSpend / totalEnrol : null;

  for (const row of paid) {
    const cpe = row.cpe[leadModel];
    row.ratio = cpe !== null && blended ? cpe / blended : null;
    if (row.ratio === null) row.action = { id: "review", label: "Review", why: "No enrolments credited" };
    else if (row.ratio < 0.8) row.action = { id: "scale", label: "Scale (test)", why: "Cheaper than average" };
    else if (row.ratio > 1.25) row.action = { id: "review", label: "Review", why: "Costlier than average" };
    else row.action = { id: "hold", label: "Hold", why: "Close to average" };

    // Does last touch tell a different story?
    const l = row.cpe.last;
    const m = row.cpe[leadModel];
    row.lastNote = null;
    if (l !== null && m !== null) {
      if (l < m * 0.7) row.lastNote = "Last touch flatters it";
      else if (l > m * 1.4) row.lastNote = "Last touch undersells it";
    } else if (l === null && m !== null) row.lastNote = "Invisible on last touch";
  }
  paid.sort((a, b) => b.spend - a.spend);
  return { rows: paid, owned, totalSpend, totalEnrol, blended };
}

export function renderBudget(el, r, ctx) {
  if (spend === null) loadSpend();
  const stability = stabilityCheck(r.journeys, ctx.markovOrder);
  const leadModel = stability.stable ? "markov" : "ushaped";
  const leadLabel = leadModel === "markov" ? "Markov" : "U-shaped";
  lastResult = { r, ctx, leadModel, leadLabel };

  const channels = spendChannels(r);
  const freeChannels = r.channels.filter((c) => NO_SPEND.has(c) && c !== "unknown" && c !== "unmapped");

  el.innerHTML = `
  <section class="card">
    <div class="eyebrow">For marketing managers</div>
    <h1 class="ex-title" style="font-size:28px">Plan budget with attribution</h1>
    <p class="ex-lede" style="font-size:16px">Turn enrolment credit into <b>cost per enrolment</b> for each channel, see where the models disagree, and size a test before moving money.</p>
    <ol class="bp-steps">
      <li><b>1</b><span>Enter spend for the period</span></li>
      <li><b>2</b><span>Compare cost per enrolment</span></li>
      <li><b>3</b><span>Decide, then test the move</span></li>
    </ol>
    ${
      stability.stable
        ? `<div class="callout ok" style="margin-top:16px"><b>✓ Using Markov.</b> It's stable on this data (shares move by at most ${(stability.worst * 100).toFixed(1)} points between random halves), so actions below are based on Markov's enrolments.</div>`
        : `<div class="callout warn" style="margin-top:16px"><b>! Using U-shaped.</b> Markov isn't stable on this data yet (shares move by up to ${(stability.worst * 100).toFixed(1)} points between random halves), so actions below are based on U-shaped. Treat them as directional.</div>`
    }
  </section>

  <section class="card">
    <div class="card-head">
      <div><h2>1. Spend for the period</h2>
        <p>Enrolments here come from journeys between <b>${ctx.fmtDate(r.range.from)}</b> and <b>${ctx.fmtDate(r.range.to)}</b>. Enter media spend for the same period.</p></div>
      <div class="btn-row">
        <span class="badge ${usingSample ? "badge-grey" : "badge-blue"}" id="bp-source">${usingSample ? "Sample figures: replace with yours" : "Your figures (saved in this browser)"}</span>
        <button class="btn btn-tertiary" id="bp-reset">Reset to sample</button>
      </div>
    </div>
    <div class="bp-inputs">
      ${channels
        .map(
          (c) => `<label class="bp-input"><span>${esc(channelLabel(c))}</span>
            <span class="bp-field"><i>₹</i><input type="number" min="0" step="1000" inputmode="numeric" data-spend="${c}" value="${Math.round(spend[c] ?? 0)}" aria-label="Spend on ${esc(channelLabel(c))} in rupees" /></span>
            <small class="muted" data-spend-label="${c}">${compact(spend[c] ?? 0)}${OWNED.has(c) ? " · owned channel" : ""}</small></label>`,
        )
        .join("")}
    </div>
    ${freeChannels.length ? `<p class="small muted" style="margin-top:12px">No media spend: ${freeChannels.map((c) => esc(channelLabel(c))).join(", ")}. They still get enrolment credit on the Overview.</p>` : ""}
    <div class="kpis" style="margin-top:16px" id="bp-kpis"></div>
  </section>

  <section class="card">
    <div class="card-head"><div><h2>2. Cost per enrolment</h2><p>Spend divided by the enrolments each model credits to the channel. Lower is better.</p></div></div>
    <div class="legend" id="bp-legend"></div>
    <div id="bp-chart"></div>
    <div id="bp-table" style="margin-top:16px"></div>
    <p class="small muted" style="margin-top:8px">“Best at” comes from the <a href="#roles" data-goto="roles">Channel roles</a> tab: judge a discovery channel on the leads it finds, not only on cost per enrolment. Action rule, on ${leadLabel}: <b>Scale (test)</b> if cost per enrolment is under 80% of the average across paid channels, <b>Review</b> if it's over 125%, otherwise <b>Hold</b>.</p>
  </section>

  <section class="card">
    <div class="card-head"><div><h2>3. What if we move budget?</h2><p>A rough size for a test, using today's ${leadLabel} cost per enrolment.</p></div></div>
    <div class="bp-whatif">
      <label>Move<span class="bp-field"><i>₹</i><input type="number" min="0" step="10000" id="bp-amount" aria-label="Amount to move in rupees" /></span></label>
      <label>from<select id="bp-from"></select></label>
      <label>to<select id="bp-to"></select></label>
    </div>
    <div id="bp-whatif-out" style="margin-top:14px"></div>
    <p class="small muted" style="margin-top:8px">This assumes every extra rupee performs like the average rupee does today. In practice returns fall as spend rises, so use it to size a test, not as a forecast.</p>
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>How to use it</h2>
      <ul class="ex-list">
        <li><b>Judge channels on ${leadLabel}, not last touch.</b> Last touch rewards whatever came right before enrolment, often brand search and retargeting.</li>
        <li><b>Channels that start journeys look weak on last touch.</b> Meta and influencer bring leads in; check their ${leadLabel} cost before cutting.</li>
        <li><b>Move 10–20% at a time, one channel at a time,</b> and keep a holdout (a region or a period without the change) so you can measure the real lift.</li>
        <li><b>Nurture costs little.</b> WhatsApp, email and SMS have tiny spend, so their lever is coverage and tracking, not budget.</li>
      </ul>
    </section>
    <section class="card">
      <h2>Monthly routine</h2>
      <ol class="ex-list">
        <li>Load the latest touch-history export and enter last period's spend.</li>
        <li>Check the verdict at the top: Markov stable, or fall back to U-shaped.</li>
        <li>Review channels marked <b>Review</b> and any where last touch tells a different story.</li>
        <li>Pick one move, size it here, and run it with a holdout.</li>
        <li>Next month, compare the channel's cost per enrolment before and after.</li>
      </ol>
    </section>
  </div>`;

  // Inputs: update outputs only, so typing keeps focus.
  el.querySelectorAll("[data-spend]").forEach((input) =>
    input.addEventListener("input", () => {
      spend[input.dataset.spend] = Math.max(0, Number(input.value) || 0);
      const label = el.querySelector(`[data-spend-label="${input.dataset.spend}"]`);
      if (label) label.textContent = compact(spend[input.dataset.spend]) + (OWNED.has(input.dataset.spend) ? " · owned channel" : "");
      usingSample = false;
      saveSpend();
      el.querySelector("#bp-source").className = "badge badge-blue";
      el.querySelector("#bp-source").textContent = "Your figures (saved in this browser)";
      updateOutputs(el);
    }),
  );
  el.querySelector("#bp-reset").addEventListener("click", () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // nothing to clear
    }
    spend = { ...SAMPLE_SPEND };
    usingSample = true;
    renderBudget(el, r, ctx);
  });
  ["#bp-amount", "#bp-from", "#bp-to"].forEach((sel) => el.querySelector(sel).addEventListener("input", () => renderWhatIf(el)));

  updateOutputs(el);
}

const ROLE_BADGE = { discovery: ["badge-purple", "Discovery"], reengagement: ["badge-blue", "Re-engagement"], enrolment: ["badge-green", "Enrolment"] };
function bestAt(r, channel) {
  const row = r.roles?.rows.find((x) => x.channel === channel);
  const [cls, label] = ROLE_BADGE[row?.bestAt] ?? ["badge-grey", "Balanced"];
  return `<span class="badge ${cls}">${label}</span>`;
}

function updateOutputs(el) {
  const { r, ctx, leadModel, leadLabel } = lastResult;
  const a = analyse(r, leadModel);

  el.querySelector("#bp-kpis").innerHTML = [
    ["Paid media spend", compact(a.totalSpend), `${a.rows.length} paid channels`],
    [`Enrolments credited (${leadLabel})`, num(a.totalEnrol), "to paid channels"],
    ["Average cost per enrolment", a.blended ? rupees(a.blended) : "—", "across paid channels"],
    ["Channels to scale / review", `${a.rows.filter((x) => x.action.id === "scale").length} / ${a.rows.filter((x) => x.action.id === "review").length}`, "test before moving"],
  ]
    .map(([l, v, n]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="note">${n}</div></div>`)
    .join("");

  // Chart: lead model vs last touch, the comparison that matters most.
  const shown = [leadModel, "last"];
  el.querySelector("#bp-legend").innerHTML = shown
    .map((m) => `<span class="chip"><span class="dot" style="background:${ctx.color(m)}"></span>${MODELS.find((x) => x.id === m).label}</span>`)
    .join("");
  const chartRows = a.rows.filter((row) => row.cpe[leadModel] !== null || row.cpe.last !== null);
  groupedBarChart(el.querySelector("#bp-chart"), {
    rows: chartRows.map((row) => ({ id: row.channel, label: channelLabel(row.channel), short: channelLabel(row.channel).replace("Instagram influencer", "Influencer") })),
    series: shown.map((m) => ({
      id: m,
      label: MODELS.find((x) => x.id === m).label,
      color: ctx.color(m),
      values: Object.fromEntries(chartRows.map((row) => [row.channel, row.cpe[m] ?? 0])),
    })),
    format: (v) => compact(v),
    labelSeries: leadModel,
  });

  const actionBadge = { scale: "badge-green", hold: "badge-grey", review: "badge-red" };
  const cell = (v) => (v === null ? "—" : rupees(v));
  el.querySelector("#bp-table").innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>Paid channel</th><th>Best at</th><th class="num">Spend</th><th class="num">Enrolments (${leadLabel})</th><th class="num">Cost / enrolment · ${leadLabel}</th><th class="num">Cost / enrolment · Last touch</th><th class="num">vs average</th><th>Action</th></tr></thead>
    <tbody>${a.rows
      .map(
        (row) => `<tr><td>${esc(channelLabel(row.channel))}</td><td>${bestAt(r, row.channel)}</td><td class="num nowrap">${compact(row.spend)}</td><td class="num">${num(row.credit[leadModel], 1)}</td>
        <td class="num bp-lead nowrap">${cell(row.cpe[leadModel])}</td><td class="num nowrap">${cell(row.cpe.last)}</td>
        <td class="num">${row.ratio === null ? "—" : `${Math.round(row.ratio * 100)}%`}</td>
        <td><span class="badge ${actionBadge[row.action.id]}">${row.action.label}</span>${row.lastNote ? `<div class="small muted" style="margin-top:4px">${row.lastNote}</div>` : ""}</td></tr>`,
      )
      .join("")}</tbody></table></div>
    ${
      a.owned.length
        ? `<div class="callout" style="margin-top:12px"><b>Owned channels are not budget-driven.</b> ${a.owned
            .map((row) => `${esc(channelLabel(row.channel))} costs ${cell(row.cpe[leadModel])} per enrolment`)
            .join(", ")} (${leadLabel}). These look cheap because the spend is a platform cost and they only reach leads you already have. Their lever is coverage and tracking, so they're left out of the averages, actions and what-if.</div>`
        : ""
    }
    <details class="bp-more"><summary>Cost per enrolment under all four models</summary>
      <div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>Channel</th>${MODELS.map((m) => `<th class="num">${m.label}</th>`).join("")}</tr></thead>
      <tbody>${[...a.rows, ...a.owned].map((row) => `<tr><td>${esc(channelLabel(row.channel))}</td>${MODELS.map((m) => `<td class="num nowrap">${cell(row.cpe[m.id])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    </details>`;

  // What-if selectors follow the channels that have spend.
  const from = el.querySelector("#bp-from");
  const to = el.querySelector("#bp-to");
  const keepFrom = from.value;
  const keepTo = to.value;
  const options = a.rows.map((row) => `<option value="${row.channel}">${esc(channelLabel(row.channel))}</option>`).join("");
  from.innerHTML = options;
  to.innerHTML = options;
  const byCost = [...a.rows].filter((row) => row.cpe[leadModel] !== null).sort((x, y) => x.cpe[leadModel] - y.cpe[leadModel]);
  from.value = a.rows.some((row) => row.channel === keepFrom) ? keepFrom : byCost.at(-1)?.channel ?? "";
  to.value = a.rows.some((row) => row.channel === keepTo) ? keepTo : byCost[0]?.channel ?? "";
  const amount = el.querySelector("#bp-amount");
  if (!amount.value) amount.value = String(Math.round(((spend[from.value] ?? 0) * 0.1) / 10000) * 10000);
  lastResult.analysis = a;
  renderWhatIf(el);
}

function renderWhatIf(el) {
  const { leadModel, leadLabel, analysis: a } = lastResult;
  const out = el.querySelector("#bp-whatif-out");
  const fromRow = a.rows.find((row) => row.channel === el.querySelector("#bp-from").value);
  const toRow = a.rows.find((row) => row.channel === el.querySelector("#bp-to").value);
  const amount = Math.max(0, Number(el.querySelector("#bp-amount").value) || 0);
  if (!fromRow || !toRow || fromRow === toRow) {
    out.innerHTML = `<div class="callout">Pick two different channels.</div>`;
    return;
  }
  if (amount > fromRow.spend) {
    out.innerHTML = `<div class="callout warn">That's more than the ${compact(fromRow.spend)} spent on ${esc(channelLabel(fromRow.channel))}.</div>`;
    return;
  }
  const perRupee = (row) => (row.spend > 0 ? row.credit[leadModel] / row.spend : 0);
  const big = amount > toRow.spend * 0.5;
  const lost = amount * perRupee(fromRow);
  const gained = amount * perRupee(toRow);
  const net = gained - lost;
  const share = a.totalEnrol > 0 ? net / a.totalEnrol : 0;
  out.innerHTML = `<div class="bp-result">
      <div><span>${esc(channelLabel(fromRow.channel))}</span><b class="delta-down">−${num(lost, 1)}</b><small>enrolments</small></div>
      <div><span>${esc(channelLabel(toRow.channel))}</span><b class="delta-up">+${num(gained, 1)}</b><small>enrolments</small></div>
      <div><span>Net change</span><b class="${net >= 0 ? "delta-up" : "delta-down"}">${net >= 0 ? "+" : "−"}${num(Math.abs(net), 1)}</b><small>${net >= 0 ? "+" : "−"}${(Math.abs(share) * 100).toFixed(1)}% of paid enrolments</small></div>
    </div>
    ${big ? `<div class="callout warn" style="margin-top:12px">This adds more than half of ${esc(channelLabel(toRow.channel))}'s current spend. Returns usually fall well before that, so the gain above is likely too high. Test a smaller step first.</div>` : ""}
    <p class="small" style="margin-top:10px">${
      net > 0
        ? `Worth testing: move ${compact(amount)} for a month in one region, keep another region as a holdout, and compare ${leadLabel} cost per enrolment.`
        : `On today's numbers this move loses enrolments. Try the reverse direction or a different pair.`
    }</p>`;
}
