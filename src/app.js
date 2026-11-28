import { CHANNELS, channelLabel } from "./parse.js";
import { DEFAULT_SETTINGS, prepareTouches, buildJourneys, pathTable, reengagementStats, toMs } from "./pipeline.js";
import { MODELS, runAllModels, markovModel } from "./models.js";
import { touchCredits, leadLevelMarkov } from "./leadCredit.js";
import { generateDataset, SAMPLE_JOURNEY, DEFAULT_SAMPLE } from "./synth.js";
import { parseCsv, toCsv } from "./csv.js";
import { groupedBarChart } from "./charts.js";

// ---------------------------------------------------------------- state

const MODEL_COLORS = { markov: "--series-1", first: "--series-2", last: "--series-3", ushaped: "--series-4", linear: "--series-5" };
const GROUP_COLORS = { Paid: "var(--purple-ink)", Organic: "var(--green)", Owned: "var(--blue-ink)", Other: "var(--ash)" };
const OWNED = ["whatsapp", "email", "sms", "counsellor_call"];

const state = {
  settings: { ...DEFAULT_SETTINGS },
  data: null, // { touches, leads, meta, label, isSample }
  visible: { markov: true, first: true, last: true, ushaped: true, linear: false },
  creditView: "chart",
  leadFilter: "multi",
  leadSearch: "",
  selectedLead: null,
  valOrder: 1,
  result: null,
};
let prepCache = { key: null, byLead: null };
let reference = null;
let jsReference = null;

const $ = (sel) => document.querySelector(sel);
const fmtInt = (n) => Math.round(n).toLocaleString("en-IN");
const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
const color = (model) => getComputedStyle(document.documentElement).getPropertyValue(MODEL_COLORS[model]).trim();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
const fmtDate = (ms) => (ms === null ? "—" : dateFmt.format(ms));
const fmtDateTime = (ms) => (ms === null ? "—" : `${dateFmt.format(ms)}, ${timeFmt.format(ms)}`);
const groupOf = (c) => CHANNELS[c]?.group ?? "Other";

function channelChip(c) {
  return `<span class="chip"><span class="dot" style="background:${GROUP_COLORS[groupOf(c)]}"></span>${esc(channelLabel(c))}</span>`;
}
// "Enrolled" / "Qualified", following the conversion event setting.
const eventWord = () => (state.settings.conversionEvent === "enrolled" ? "Enrolled" : "Qualified");
const notWord = () => (state.settings.conversionEvent === "enrolled" ? "Not enrolled" : "Not qualified");

function pathChips(channels, converted) {
  const end = converted === null ? "" : converted
    ? `<span class="arrow">→</span><span class="end badge-green">${eventWord()}</span>`
    : `<span class="arrow">→</span><span class="end badge-grey">${notWord()}</span>`;
  return `<div class="path">${channels.map(channelChip).join('<span class="arrow">→</span>')}${end}</div>`;
}

// ---------------------------------------------------------------- compute

function compute() {
  const s = state.settings;
  const key = `${state.data.version}|${s.splitBrand}|${s.reengagementDays}`;
  if (prepCache.key !== key) prepCache = { key, byLead: prepareTouches(state.data.touches, s) };
  const byLead = prepCache.byLead;
  const { journeys, dropped, immature, cutoffMs } = buildJourneys(byLead, state.data.leads, s);
  const paths = pathTable(journeys);
  const { markov, credit } = runAllModels(paths, s.markovOrder);
  const leadLevel = leadLevelMarkov(journeys, markov, { splitRule: s.splitRule, reconcile: s.reconcile });
  const channels = [...new Set(Object.keys(markov.attributed).concat(...Object.values(credit).map(Object.keys)))];
  channels.sort((a, b) => (markov.attributed[b] ?? 0) - (markov.attributed[a] ?? 0));
  const leadCreditById = new Map(leadLevel.rows.map((r) => [r.journey.lead_id, r.credits]));
  const journeyById = new Map(journeys.map((j) => [j.lead_id, j]));
  let minMs = Infinity;
  let maxMs = -Infinity;
  for (const j of journeys) {
    minMs = Math.min(minMs, j.touches[0].ms);
    maxMs = Math.max(maxMs, j.anchorMs);
  }
  state.result = {
    byLead, journeys, dropped, immature, cutoffMs, paths, markov, credit, leadLevel, channels, leadCreditById, journeyById,
    reeng: reengagementStats(byLead),
    unmapped: [...byLead.values()].flat().filter((t) => t.channel === "unmapped").length,
    range: { from: minMs, to: maxMs },
  };
}

function share(model, c) {
  const total = state.result.markov.totalConversions;
  return total > 0 ? (state.result.credit[model][c] ?? 0) / total : 0;
}

// ---------------------------------------------------------------- render: overview

function renderKpis() {
  const r = state.result;
  const conv = r.journeys.filter((j) => j.converted);
  const multi = conv.filter((j) => new Set(j.steps.map((s) => s.channel)).size > 1).length;
  const existing = r.reeng.paidSubmits ? (r.reeng.paidReengagement + r.reeng.paidReacquired) / r.reeng.paidSubmits : 0;
  const event = state.settings.conversionEvent === "enrolled" ? "Enrolled" : "Qualified";
  const leadsNote = r.immature > 0 ? `${fmtInt(r.immature)} newer leads left out` : `${fmtInt(r.paths.length)} distinct paths`;
  $("#kpis").innerHTML = [
    ["Leads modelled", fmtInt(r.journeys.length), leadsNote],
    [event, fmtInt(conv.length), `${pct(r.markov.observedConversionRate)} of leads`],
    ["Multi-channel journeys", pct(conv.length ? multi / conv.length : 0, 0), `of ${eventWord().toLowerCase()} leads`],
    ["Paid submits from existing leads", pct(existing, 0), `${fmtInt(r.reeng.paidReengagement)} re-engagements`],
  ]
    .map(([l, v, n]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="note">${n}</div></div>`)
    .join("");
}

function renderInsights() {
  const r = state.result;
  const items = [];
  const paid = r.channels.filter((c) => groupOf(c) === "Paid");
  const overLast = paid.map((c) => ({ c, d: share("last", c) - share("markov", c) })).sort((a, b) => b.d - a.d)[0];
  if (overLast && overLast.d > 0.01) {
    items.push(["badge-red", "Over-credit", `Last touch gives <b>${esc(channelLabel(overLast.c))}</b> ${pct(share("last", overLast.c))} of conversions. Markov gives it ${pct(share("markov", overLast.c))}.`]);
  }
  const ownedFirst = OWNED.reduce((a, c) => a + share("first", c), 0);
  const ownedMarkov = OWNED.reduce((a, c) => a + share("markov", c), 0);
  if (ownedMarkov > 0) {
    items.push(["badge-blue", "Nurture", `First touch gives WhatsApp, email, SMS and counsellor calls ${pct(ownedFirst)} combined. Markov gives them <b>${pct(ownedMarkov)}</b>.`]);
  }
  const under = r.channels.filter((c) => groupOf(c) !== "Owned").map((c) => ({ c, d: share("first", c) - share("markov", c) })).sort((a, b) => b.d - a.d)[0];
  if (under && under.d > 0.01) {
    items.push(["badge-purple", "Acquisition", `<b>${esc(channelLabel(under.c))}</b> brings leads in (${pct(share("first", under.c))} on first touch), but conversions depend on it less: ${pct(share("markov", under.c))} on Markov.`]);
  }
  if (r.reeng.paidSubmits > 0) {
    const ex = (r.reeng.paidReengagement + r.reeng.paidReacquired) / r.reeng.paidSubmits;
    items.push(["badge-grey", "Re-engagement", `${pct(ex, 0)} of paid lead submits came from leads that already existed. With a ${state.settings.reengagementDays}-day window, ${fmtInt(r.reeng.paidReengagement)} of them count as re-engagements, not new paid acquisitions.`]);
  }
  if (r.unmapped > 0) items.push(["badge-red", "Data", `${fmtInt(r.unmapped)} touches matched no mapping rule and sit in “Unmapped”. Review them before trusting the split.`]);
  $("#insights").innerHTML = items.map(([cls, tag, text]) => `<li><span class="badge ${cls}">${tag}</span><span>${text}</span></li>`).join("");
}

function renderCredit() {
  const r = state.result;
  $("#credit-legend").innerHTML = MODELS.map(
    (m) => `<button data-model="${m.id}" aria-pressed="${state.visible[m.id]}"><span class="dot" style="background:${color(m.id)}"></span>${m.label}</button>`,
  ).join("");
  const order = state.settings.markovOrder;
  $("#credit-sub").textContent = `Share of ${fmtInt(r.markov.totalConversions)} conversions each model gives each channel. Markov order ${order}.`;

  const rows = r.channels.map((c) => ({ id: c, label: channelLabel(c), short: channelLabel(c).replace("Google Ads · ", "GAds · ").replace("Instagram influencer", "Influencer") }));
  const series = MODELS.map((m) => ({
    id: m.id, label: m.label, color: color(m.id), visible: state.visible[m.id],
    values: Object.fromEntries(r.channels.map((c) => [c, share(m.id, c)])),
  }));
  groupedBarChart($("#credit-chart"), { rows, series, labelSeries: "markov" });

  const head = `<tr><th>Channel</th>${MODELS.map((m) => `<th class="num">${m.label}</th>`).join("")}<th class="num">Markov − last</th><th class="num">Markov conv.</th></tr>`;
  const body = r.channels
    .map((c) => {
      const d = share("markov", c) - share("last", c);
      return `<tr><td><div class="cell-channel">${channelChip(c)}</div></td>${MODELS.map((m) => `<td class="num">${pct(share(m.id, c))}</td>`).join("")}
        <td class="num ${d >= 0 ? "delta-up" : "delta-down"}">${d >= 0 ? "+" : "−"}${(Math.abs(d) * 100).toFixed(1)} pts</td><td class="num">${fmtInt(r.markov.attributed[c] ?? 0)}</td></tr>`;
    })
    .join("");
  $("#credit-table").innerHTML = `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
  $("#credit-chart").classList.toggle("hidden", state.creditView !== "chart");
  $("#credit-legend").classList.toggle("hidden", state.creditView !== "chart");
  $("#credit-table").classList.toggle("hidden", state.creditView !== "table");
  document.querySelectorAll("#credit-view button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === state.creditView)));
}

function renderRemoval() {
  const r = state.result;
  const rows = r.channels.map((c) => ({ id: c, label: channelLabel(c), short: channelLabel(c).replace("Google Ads · ", "GAds · ").replace("Instagram influencer", "Influencer") }));
  groupedBarChart($("#re-chart"), {
    rows,
    series: [{ id: "re", label: "Removal effect", color: color("markov"), values: r.markov.removalEffects }],
    labelAll: true,
  });
}

function renderPaths() {
  const r = state.result;
  const top = [...r.paths].sort((a, b) => b.conversions + b.nulls - (a.conversions + a.nulls)).slice(0, 8);
  $("#paths-table").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Path</th><th class="num">Leads</th><th class="num">Conv. rate</th></tr></thead><tbody>${top
    .map((p) => {
      const n = p.conversions + p.nulls;
      return `<tr><td class="small">${p.path.split(" > ").map((c) => esc(channelLabel(c))).join(" → ")}</td><td class="num">${fmtInt(n)}</td><td class="num">${pct(n ? p.conversions / n : 0)}</td></tr>`;
    })
    .join("")}</tbody></table></div>`;
}

function renderGap() {
  const g = state.result.leadLevel.gap;
  const reconciled = state.settings.reconcile;
  $("#gap-table").innerHTML = `
    <div class="callout ${reconciled ? "ok" : "warn"}" style="margin-bottom:12px">${
      reconciled
        ? "Reconciliation is on: lead-level credit is rescaled per channel, so the lead table adds up to the channel table. A single lead's credits may then add up to slightly more or less than 100%."
        : "Reconciliation is off: each lead's credits add up to exactly 100%, but summing them gives the “Lead-level sum” column, not the channel totals."
    }</div>
    ${Math.max(...g.map((r) => Math.max(r.factor, 1 / r.factor))) > 2 ? `<div class="callout warn" style="margin-bottom:12px">Some factors are far from 1. Low-volume channels get much more credit at channel level than per-lead weighting gives them, so report channel-level numbers and use lead level for drill-down only.</div>` : ""}
    <div class="table-wrap"><table><thead><tr><th>Channel</th><th class="num">Channel level</th><th class="num">Lead-level sum</th><th class="num">Gap</th><th class="num">Factor</th></tr></thead><tbody>${g
      .map((row) => {
        const gap = row.leadLevelSum - row.channelLevel;
        return `<tr><td><div class="cell-channel">${channelChip(row.channel)}</div></td><td class="num">${row.channelLevel.toFixed(1)}</td><td class="num">${row.leadLevelSum.toFixed(1)}</td>
        <td class="num ${gap >= 0 ? "delta-up" : "delta-down"}">${gap >= 0 ? "+" : "−"}${Math.abs(gap).toFixed(1)}</td><td class="num">× ${row.factor.toFixed(3)}</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
}

// ---------------------------------------------------------------- render: leads

function leadMatches(j) {
  if (state.leadSearch && !j.lead_id.toLowerCase().includes(state.leadSearch.toLowerCase())) return false;
  if (state.leadFilter === "multi") return j.converted && new Set(j.steps.map((s) => s.channel)).size > 1;
  if (state.leadFilter === "converted") return j.converted;
  return !j.converted;
}

function renderLeadList() {
  const f = document.querySelectorAll("#lead-filter button");
  f[1].textContent = eventWord();
  f[2].textContent = notWord();
  const all = state.result.journeys.filter(leadMatches);
  const shown = all.slice(0, 250);
  $("#lead-count").textContent = `${fmtInt(all.length)} leads${all.length > shown.length ? ` · showing first ${shown.length}` : ""}`;
  if (!state.selectedLead || !state.result.journeyById.has(state.selectedLead)) {
    const pickOne = all.find((j) => j.steps.length >= 3) ?? all[0];
    state.selectedLead = pickOne?.lead_id ?? null;
  }
  $("#lead-list").innerHTML = shown
    .map(
      (j) => `<button data-lead="${esc(j.lead_id)}" aria-current="${j.lead_id === state.selectedLead}">
        <span class="id">${esc(j.lead_id)}</span>
        <span class="mini-path">${j.steps.map((s) => esc(channelLabel(s.channel))).join(" → ")}</span></button>`,
    )
    .join("") || `<div class="small muted" style="padding:12px">No leads match.</div>`;
  renderLeadDetail();
}

function creditTable(journey, credits, reconciled) {
  const models = MODELS.map((m) => ({
    ...m,
    credits: m.id === "markov" && credits ? credits : touchCredits(journey, m.id, state.result.markov.removalEffects, state.settings.splitRule),
  }));
  const rows = journey.touches
    .map((t, i) => `<tr><td class="num muted">${i + 1}</td><td>${channelChip(t.channel)}</td><td class="small campaign">${esc(t.tags.campaign ?? "—")}</td>${models.map((m) => `<td class="num">${pct(m.credits[i])}</td>`).join("")}</tr>`)
    .join("");
  const byChannel = {};
  journey.touches.forEach((t, i) => models.forEach((m) => {
    byChannel[t.channel] ??= {};
    byChannel[t.channel][m.id] = (byChannel[t.channel][m.id] ?? 0) + m.credits[i];
  }));
  const totals = Object.entries(byChannel)
    .map(([c, v]) => `<tr><td></td><td>${channelChip(c)}</td><td class="muted small">channel total</td>${models.map((m) => `<td class="num"><b>${pct(v[m.id])}</b></td>`).join("")}</tr>`)
    .join("");
  const leadTotal = `<tr class="total"><td></td><td><b>Lead total</b></td><td class="muted small">${reconciled ? "Markov reconciled to channel totals" : ""}</td>${models.map((m) => `<td class="num"><b>${pct(m.credits.reduce((a, b) => a + b, 0))}</b></td>`).join("")}</tr>`;
  return `<div class="table-wrap"><table><thead><tr><th class="num">#</th><th>Channel</th><th>Campaign</th>${models.map((m) => `<th class="num">${m.label}</th>`).join("")}</tr></thead>
    <tbody>${rows}${totals}${leadTotal}</tbody></table></div>`;
}

function timeline(allTouches, journey) {
  const inSet = new Set(journey ? journey.touches : []);
  return `<ol class="timeline">${allTouches
    .map((t) => {
      const out = !inSet.has(t);
      let reason = "";
      if (out && journey) reason = journey.converted && t.ms > journey.conversionMs ? `after ${state.settings.conversionEvent === "enrolled" ? "enrolment" : "qualification"}` : "outside lookback / excluded";
      const labelBadge = {
        new_lead: `<span class="badge badge-purple">New lead</span>`,
        reengagement: `<span class="badge badge-blue">Re-engagement</span>`,
        reacquired: `<span class="badge badge-red">Re-acquired</span>`,
      }[t.label] ?? `<span class="badge badge-grey">${esc(t.label)}</span>`;
      const tags = [t.tags.campaign, t.tags.program, t.tags.keyword ? `“${t.tags.keyword}”` : null].filter(Boolean).map(esc).join(" · ");
      return `<li class="${out ? "out" : ""}"><div class="when">${fmtDate(t.ms)}<br>${timeFmt.format(t.ms)}</div>
        <div class="rail"><span class="node" style="background:${GROUP_COLORS[groupOf(t.channel)]}"></span></div>
        <div class="what"><div class="line1">${channelChip(t.channel)}${labelBadge}${out ? `<span class="small muted">${reason}</span>` : ""}</div>
        <div class="line2">${tags ? `${tags} · ` : ""}<span class="mono" title="Mapping rule">${esc(t.rule)}</span></div></div></li>`;
    })
    .join("")}</ol>`;
}

function leadDetailHtml(journey, allTouches, credits, extra = "", reconciled = false) {
  const head = `<div class="card-head"><div><h2 class="mono" style="font-size:18px">${esc(journey.lead_id)}</h2>
    <p>${journey.converted ? `${eventWord()} ${fmtDateTime(journey.conversionMs)}` : notWord()} · source of record: ${esc(channelLabel(journey.sourceOfRecord ?? "—"))}</p></div>
    ${journey.converted ? `<span class="badge badge-green">${eventWord()}</span>` : `<span class="badge badge-grey">${notWord()}</span>`}</div>`;
  const path = `<div class="eyebrow" style="margin-bottom:8px">Path the model sees</div>${pathChips(journey.steps.map((s) => s.channel), journey.converted)}`;
  const credit = journey.converted
    ? `<div class="eyebrow" style="margin:20px 0 8px">Credit per touch</div>${creditTable(journey, credits, reconciled)}`
    : `<div class="callout" style="margin-top:16px">This lead has not converted, so it earns no credit. It still matters: it is one of the failed paths Markov learns from.</div>`;
  return `${head}${extra}${path}<div class="eyebrow" style="margin:20px 0 8px">Timeline</div>${timeline(allTouches, journey)}${credit}`;
}

function renderLeadDetail() {
  const j = state.result.journeyById.get(state.selectedLead);
  if (!j) {
    $("#lead-detail").innerHTML = `<p class="muted">Pick a lead.</p>`;
    return;
  }
  const all = state.result.byLead.get(j.lead_id) ?? j.touches;
  $("#lead-detail").innerHTML = leadDetailHtml(j, all, state.result.leadCreditById.get(j.lead_id), "", state.settings.reconcile);
}

// ---------------------------------------------------------------- render: try

function normaliseTs(raw) {
  let s = raw.trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) s += ":00";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T12:00:00";
  if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) s += "+05:30";
  return s;
}

function runTry() {
  const lines = $("#try-input").value.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const touches = [];
  let guessed = 0;
  const base = Date.parse("2026-09-01T12:00:00+05:30");
  lines.forEach((line, i) => {
    const m = line.match(/^([^,]*?),\s*(\S+)(?:\s*,\s*(\w+))?\s*$/);
    let ts;
    let url;
    let type = "lead_submit";
    if (m && toMs(normaliseTs(m[1])) !== null) {
      ts = normaliseTs(m[1]);
      url = m[2];
      if (m[3]) type = m[3].toLowerCase();
    } else {
      guessed++;
      ts = new Date(base + i * 86400000).toISOString();
      url = line.replace(/^,\s*/, "");
    }
    touches.push({ lead_id: "PASTED", timestamp: ts, url: type === "call" ? "" : url, touch_type: type, referrer: "" });
  });
  if (touches.length === 0) {
    $("#try-output").innerHTML = `<p class="muted">Paste at least one line.</p>`;
    return;
  }
  const convRaw = $("#try-conv").value;
  const conv = convRaw ? normaliseTs(convRaw) : "";
  const byLead = prepareTouches(touches, state.settings);
  const { journeys } = buildJourneys(byLead, [{ lead_id: "PASTED", qualified_at: conv, enrolled_at: conv }], { ...state.settings, minLeadAgeDays: 0 });
  const j = journeys[0];
  if (!j) {
    $("#try-output").innerHTML = `<div class="callout warn">No touches fall inside the ${state.settings.lookbackDays}-day lookback before the conversion time.</div>`;
    return;
  }
  const missing = [...new Set(j.steps.map((s) => s.channel))].filter((c) => !(c in state.result.markov.removalEffects));
  const notes = [
    guessed ? `<div class="callout warn" style="margin-bottom:12px">${guessed} line(s) had no readable timestamp, so they were placed one day apart in the order pasted.</div>` : "",
    missing.length ? `<div class="callout warn" style="margin-bottom:12px">${missing.map(channelLabel).join(", ")} ${missing.length > 1 ? "do" : "does"} not appear in the current dataset, so Markov has no removal effect for it and gives it 0%.</div>` : "",
    `<div class="callout" style="margin-bottom:16px">Markov credit uses the removal effects learned from the current dataset (${fmtInt(state.result.journeys.length)} leads). One lead alone can't train a Markov model.</div>`,
  ].join("");
  const credits = touchCredits(j, "markov", state.result.markov.removalEffects, state.settings.splitRule);
  $("#try-output").innerHTML = leadDetailHtml(j, byLead.get("PASTED"), credits, notes);
}

// ---------------------------------------------------------------- render: stability

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function renderStability() {
  const r = state.result;
  const order = state.settings.markovOrder;
  const sorted = [...r.journeys].sort((a, b) => a.anchorMs - b.anchorMs);
  const mid = Math.floor(sorted.length / 2);
  const splits = [
    { name: "Earlier vs later half", sub: `${fmtDate(sorted[0]?.anchorMs ?? null)} – ${fmtDate(sorted[mid]?.anchorMs ?? null)} vs ${fmtDate(sorted[mid]?.anchorMs ?? null)} – ${fmtDate(sorted[sorted.length - 1]?.anchorMs ?? null)}`, a: sorted.slice(0, mid), b: sorted.slice(mid) },
    { name: "Random halves", sub: "Leads split by a hash of their ID", a: r.journeys.filter((j) => hash(j.lead_id) % 2 === 0), b: r.journeys.filter((j) => hash(j.lead_id) % 2 === 1) },
  ];
  $("#stability-body").innerHTML = splits
    .map((sp) => {
      const ma = markovModel(pathTable(sp.a), order);
      const mb = markovModel(pathTable(sp.b), order);
      let worst = 0;
      const rows = r.channels.map((c) => {
        const a = ma.shares[c] ?? 0;
        const b = mb.shares[c] ?? 0;
        const d = Math.abs(a - b);
        worst = Math.max(worst, d);
        return `<tr><td><div class="cell-channel">${channelChip(c)}</div></td><td class="num">${pct(r.markov.shares[c] ?? 0)}</td><td class="num">${pct(a)}</td><td class="num">${pct(b)}</td><td class="num ${d > 0.05 ? "delta-down" : ""}">${(d * 100).toFixed(1)} pts</td></tr>`;
      });
      const ok = worst <= 0.05;
      const badge = ok
        ? `<span class="badge badge-green">✓ Stable · max ${(worst * 100).toFixed(1)} pts</span>`
        : `<span class="badge badge-red">! Unstable · max ${(worst * 100).toFixed(1)} pts</span>`;
      return `<div style="margin-bottom:24px"><div class="card-head" style="margin-bottom:10px"><div><h3>${sp.name}</h3><p>${sp.sub} · ${fmtInt(ma.totalConversions)} vs ${fmtInt(mb.totalConversions)} conversions</p></div>${badge}</div>
        <div class="table-wrap"><table><thead><tr><th>Channel</th><th class="num">All data</th><th class="num">Half A</th><th class="num">Half B</th><th class="num">Difference</th></tr></thead><tbody>${rows.join("")}</tbody></table></div></div>`;
    })
    .join("") +
    `<div class="callout">Try 1,000 leads or Markov order 3 in the sidebar to see the check fail. That is what too little data looks like.</div>`;
}

// ---------------------------------------------------------------- render: validation

function isDefaultRun() {
  const d = state.data;
  const s = state.settings;
  return d.isSample && d.meta.nLeads === DEFAULT_SAMPLE.nLeads && d.meta.seed === DEFAULT_SAMPLE.seed &&
    Object.keys(DEFAULT_SETTINGS).every((k) => ["splitRule", "reconcile", "markovOrder"].includes(k) || s[k] === DEFAULT_SETTINGS[k]);
}

function renderValidation() {
  if (!reference || !jsReference) {
    $("#validation-body").innerHTML = `<p class="muted">Reference results not found. Run <code>python scripts/reference_channelattribution.py</code>.</p>`;
    return;
  }
  const order = state.valOrder;
  const ref = reference[`order_${order}`];
  const total = reference.total_conversions;
  const live = isDefaultRun() && state.settings.markovOrder === order ? state.result.markov.attributed : null;
  const js = live ?? jsReference[`order_${order}`].markov;
  const chans = Object.keys(ref.markov).sort((a, b) => ref.markov[b] - ref.markov[a]);
  let worst = 0;
  const rows = chans.map((c) => {
    const a = (js[c] ?? 0) / total;
    const b = ref.markov[c] / total;
    worst = Math.max(worst, Math.abs(a - b));
    return `<tr><td><div class="cell-channel">${channelChip(c)}</div></td><td class="num">${(ref.removal_effects[c] ?? 0).toFixed(4)}</td><td class="num">${pct(a, 2)}</td><td class="num">${pct(b, 2)}</td><td class="num">${(Math.abs(a - b) * 100).toFixed(2)} pts</td></tr>`;
  });
  const heur = ["first", "last", "linear"].map((k) => {
    const d = Math.max(...Object.keys(reference[k]).map((c) => Math.abs((reference[k][c] ?? 0) - (jsReference[k][c] ?? 0))));
    return `<tr><td>${MODELS.find((m) => m.id === k).label}</td><td class="num">${d < 1e-6 ? `<span class="badge badge-green">✓ Exact match</span>` : d.toFixed(4)}</td></tr>`;
  });
  $("#validation-body").innerHTML = `
    <div class="callout ${worst < 0.01 ? "ok" : "warn"}" style="margin-bottom:16px">
      ${worst < 0.01 ? "✓" : "!"} Markov order ${order}: the largest difference in any channel's share is <b>${(worst * 100).toFixed(2)} points</b>.
      ChannelAttribution estimates by simulation (1M paths here), while this demo solves the chain exactly, so small differences are simulation noise.
      ${live ? "Comparing against the run on screen right now." : "Comparing the stored run for the default sample (10,000 leads, seed 42, default settings). Reset the sidebar to defaults to compare live."}
    </div>
    <div class="table-wrap" style="margin-bottom:20px"><table><thead><tr><th>Channel</th><th class="num">Removal effect (CA)</th><th class="num">This demo</th><th class="num">ChannelAttribution</th><th class="num">Difference</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
    <h3 style="margin-bottom:8px">Heuristic models</h3>
    <div class="table-wrap" style="margin-bottom:20px"><table><thead><tr><th>Model</th><th class="num">vs ChannelAttribution heuristic_models</th></tr></thead><tbody>${heur.join("")}
      <tr><td>U-shaped</td><td class="num"><span class="badge badge-grey">Not in ChannelAttribution · covered by unit tests</span></td></tr></tbody></table></div>
    <h3 style="margin-bottom:8px">Reproduce it</h3>
    <pre class="code">pip install ChannelAttribution pandas matplotlib
node scripts/export-paths.mjs          # builds data/paths.csv from the sample
python scripts/reference_channelattribution.py</pre>
    <p class="small muted" style="margin-top:8px">${esc(reference.package)}. The same check runs in CI on every push.</p>`;
  document.querySelectorAll("#val-order button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.value) === order)));
}

// ---------------------------------------------------------------- render: method

function renderMethod() {
  $("#method-body").innerHTML = `
    <h2>How this works</h2>
    <p>Every lead's touch log becomes one journey that ends in a conversion or a drop-off. Five models then split the conversions across channels, all on the same journeys.</p>
    <h3>1. From URL to channel</h3>
    <p>Parameter names are lower-cased first (<code>utm_Medium</code> → <code>utm_medium</code>), and unfilled placeholders like <code>{gender}</code> are dropped. Then the first matching rule wins:</p>
    <ol>
      <li>Touch type <code>call</code> → counsellor call</li>
      <li><code>gclid</code>, <code>gbraid</code> or <code>wbraid</code> present → Google Ads (even with no <code>utm_source</code>)</li>
      <li><code>utm_source</code> = whatsapp / email / sms → that owned channel</li>
      <li><code>utm_source</code> + <code>utm_medium</code> → Google Ads, Meta Ads, influencer or organic</li>
      <li>Internal <code>media</code> param: <code>IGAW-Search</code> → Google Ads, <code>Instagram</code> → influencer</li>
      <li><code>fbclid</code> → Meta Ads</li>
      <li>Referrer is a search engine or social site → organic search or organic social</li>
      <li>No parameters and no referrer → direct. Anything else → Unmapped, for review</li>
    </ol>
    <p>The internal <code>source</code> param holds the university, not the traffic source. Campaign, ad group, keyword, program and landing page are kept as tags for drill-down; the model only sees the channel.</p>
    <h3>2. From touches to journeys</h3>
    <ul>
      <li>The conversion is <b>enrolment</b> (qualified lead can be selected instead). Lead submits, counsellor calls and nurture clicks are touches, so a re-submit through paid stays inside the same journey.</li>
      <li>Leads created within the minimum lead age (default 60 days) of the export date are left out. They haven't had time to enrol yet, and counting them as failed journeys would make every channel look weaker.</li>
      <li>Only touches in the lookback window before the conversion count. For leads that never converted, the window ends at their last touch.</li>
      <li>Consecutive touches from the same channel are merged into one step.</li>
      <li>Each lead submit is labelled <i>new lead</i>, <i>re-engagement</i> (within the window of the previous submit) or <i>re-acquired</i>.</li>
    </ul>
    <h3>3. The models</h3>
    <ul>
      <li><b>First touch / last touch</b> – all credit to the first or last step.</li>
      <li><b>U-shaped</b> – 40% first, 40% last, 20% shared by the middle steps (50/50 with two steps).</li>
      <li><b>Linear</b> – equal credit to every step.</li>
      <li><b>Markov</b> – builds a transition graph from all journeys, converting and not, and computes the probability of reaching a conversion from the start. Each channel is then removed in turn (its traffic goes to “no conversion”); the drop in that probability is its <b>removal effect</b>. Credit is proportional to removal effect. Same definition as the ChannelAttribution package; see the Validation tab.</li>
    </ul>
    <h3>4. Lead-level credit</h3>
    <p>Within a lead, each channel's share is its removal effect divided by the sum over the lead's channels. That share is split across the channel's steps, then across the touches merged into each step (“per step”), or across all of the channel's touches (“per touch”). Optionally, every channel is rescaled so lead-level credit adds up to the channel-level totals.</p>
    <h3>What Markov can't tell you</h3>
    <p>Markov measures how much conversions depend on a channel being in the path, not what the channel caused. In the sample data, brand search appears just before enrolment because the lead already intended to enrol, and Markov still credits it. Use holdout tests to prove incrementality before moving budget.</p>
    <h3>Upload format</h3>
    <p><code>touches.csv</code> – one row per touch:</p>
    <pre class="code">lead_id,timestamp,url,touch_type,referrer
L-10001,2026-09-14T11:22:00+05:30,https://…/online-bca-lp?utm_source=Google&amp;gclid=…,lead_submit,
L-10001,2026-09-20T18:40:00+05:30,https://…/?utm_source=whatsapp&amp;utm_medium=reengagement,click,
L-10001,2026-09-21T10:05:00+05:30,,call,</pre>
    <p><code>touch_type</code> is one of <code>lead_submit</code>, <code>click</code>, <code>visit</code>, <code>call</code>. <code>referrer</code> is optional.</p>
    <p><code>leads.csv</code> – one row per lead, including leads that never enrolled (blank dates):</p>
    <pre class="code">lead_id,university,created_at,qualified_at,enrolled_at
L-10001,univa,2026-09-14T11:22:00+05:30,2026-10-02T11:00:00+05:30,2026-10-27T16:30:00+05:30</pre>
    <p><code>created_at</code> drives the minimum-lead-age filter. <code>qualified_at</code> is only needed if you switch the conversion to qualified lead.</p>
    <h3>About the sample data</h3>
    <p>The sample is synthetic: 10,000 leads from April to November 2026, generated with a known pattern. WhatsApp clicks, counsellor calls and influencer touches raise the chance of qualifying; follow-up calls and WhatsApp after qualification raise the chance of enrolling; brand search mostly follows intent. URLs reproduce real-export quirks (capital-M <code>utm_Medium</code>, missing <code>utm_source</code>, unfilled placeholders, legacy <code>utm_medium=nurture</code>). Domains, IDs and campaign names are made up.</p>`;
}

// ---------------------------------------------------------------- downloads

function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function channelLevelJson() {
  const r = state.result;
  const round = (v, d = 4) => Math.round(v * 10 ** d) / 10 ** d;
  const iso = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
  const totals = (m) => Object.fromEntries(r.channels.filter((c) => (r.credit[m][c] ?? 0) > 0).map((c) => [c, round(r.credit[m][c], 1)]));
  return {
    model: "markov",
    markov_order: state.settings.markovOrder,
    conversion_event: state.settings.conversionEvent === "enrolled" ? "enrolment" : "qualified_lead",
    date_range: { from: iso(r.range.from), to: iso(r.range.to) },
    settings: state.settings,
    total_journeys: r.markov.totalJourneys,
    total_conversions: r.markov.totalConversions,
    baseline_conversion_rate: round(r.markov.baseConversionRate),
    channels: r.channels.map((c) => ({
      channel: c,
      removal_effect: round(r.markov.removalEffects[c] ?? 0),
      credit_share: round(r.markov.shares[c] ?? 0),
      attributed_conversions: round(r.markov.attributed[c] ?? 0, 1),
    })),
    comparison: { first_touch: totals("first"), last_touch: totals("last"), u_shaped: totals("ushaped"), linear: totals("linear") },
  };
}

function leadLevelJson() {
  const r = state.result;
  const event = state.settings.conversionEvent === "enrolled" ? "enrolment" : "qualified_lead";
  return r.leadLevel.rows.map(({ journey: j, credits }) => ({
    lead_id: j.lead_id,
    converted: true,
    conversion_event: event,
    conversion_timestamp: new Date(j.conversionMs + 330 * 60000).toISOString().slice(0, 19) + "+05:30",
    first_touch: j.steps[0].channel,
    last_touch: j.steps[j.steps.length - 1].channel,
    path_collapsed: j.steps.map((s) => s.channel),
    touches: j.touches.map((t, i) => ({
      seq: i + 1, timestamp: t.timestamp, channel: t.channel, utm_source: t.source, utm_medium: t.medium,
      campaign: t.tags.campaign, program: t.tags.program, touch_type: t.touch_type, label: t.label,
      credit: Math.round(credits[i] * 10000) / 10000,
    })),
    model: state.settings.reconcile ? "markov_removal_weighted_reconciled" : "markov_removal_weighted",
  }));
}

function onDownload(kind) {
  if (kind === "channel") download("channel-level.json", JSON.stringify(channelLevelJson(), null, 2), "application/json");
  if (kind === "lead") download("lead-level.json", JSON.stringify(leadLevelJson(), null, 2), "application/json");
  if (kind === "touches") download("touches.csv", toCsv(state.data.touches, ["lead_id", "timestamp", "url", "touch_type", "referrer"]), "text/csv");
  if (kind === "leads") download("leads.csv", toCsv(state.data.leads, ["lead_id", "university", "created_at", "qualified_at", "enrolled_at"]), "text/csv");
}

// ---------------------------------------------------------------- wiring

const renderers = {
  overview: () => { renderKpis(); renderInsights(); renderCredit(); renderRemoval(); renderPaths(); renderGap(); },
  leads: renderLeadList,
  try: runTry,
  stability: renderStability,
  validation: renderValidation,
  method: renderMethod,
};
const TABS = Object.keys(renderers);
let activeTab = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";

function showTab(name) {
  activeTab = name;
  document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
  document.querySelectorAll("[data-panel]").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== name));
}

function renderActive() {
  renderers[activeTab]();
}

function syncSettingsUi() {
  const s = state.settings;
  document.querySelectorAll("[data-setting]").forEach((node) => {
    const key = node.dataset.setting;
    if (node.classList.contains("segmented")) {
      node.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(String(s[key]) === b.dataset.value)));
    } else if (node.type === "checkbox") node.checked = Boolean(s[key]);
    else node.value = String(s[key]);
  });
}

function recompute() {
  try {
    $("#error").classList.add("hidden");
    compute();
    renderActive();
  } catch (err) {
    console.error(err);
    $("#error").textContent = `Something went wrong: ${err.message}`;
    $("#error").classList.remove("hidden");
  }
}

function setData(data) {
  state.data = { ...data, version: (state.data?.version ?? 0) + 1 };
  state.selectedLead = null;
  $("#dataset-badge").textContent = data.label;
  recompute();
}

function wire() {
  document.querySelectorAll(".tab").forEach((tab) =>
    tab.addEventListener("click", () => {
      showTab(tab.dataset.tab);
      history.replaceState(null, "", `#${activeTab}`);
      renderActive();
    }),
  );

  $("#theme-toggle").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("theme", next);
    } catch {
      // storage unavailable: the toggle still works for this visit
    }
    renderActive();
  });

  document.querySelectorAll("[data-setting]").forEach((node) => {
    const key = node.dataset.setting;
    const asNumber = node.dataset.type === "number";
    if (node.classList.contains("segmented")) {
      node.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        state.settings[key] = asNumber ? Number(b.dataset.value) : b.dataset.value;
        syncSettingsUi();
        recompute();
      });
    } else {
      node.addEventListener("change", () => {
        state.settings[key] = node.type === "checkbox" ? node.checked : asNumber ? Number(node.value) : node.value;
        recompute();
      });
    }
  });

  $("#credit-legend").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const id = b.dataset.model;
    const on = Object.values(state.visible).filter(Boolean).length;
    if (state.visible[id] && on === 1) return;
    state.visible[id] = !state.visible[id];
    renderCredit();
  });
  $("#credit-view").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.creditView = b.dataset.value;
    renderCredit();
  });

  $("#lead-filter").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.leadFilter = b.dataset.value;
    state.selectedLead = null;
    document.querySelectorAll("#lead-filter button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    renderLeadList();
  });
  $("#lead-search").addEventListener("input", (e) => {
    state.leadSearch = e.target.value.trim();
    state.selectedLead = null;
    renderLeadList();
  });
  $("#lead-list").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-lead]");
    if (!b) return;
    state.selectedLead = b.dataset.lead;
    document.querySelectorAll("#lead-list button").forEach((x) => x.setAttribute("aria-current", String(x === b)));
    renderLeadDetail();
  });

  $("#try-run").addEventListener("click", runTry);
  $("#try-reset").addEventListener("click", () => {
    $("#try-input").value = SAMPLE_JOURNEY;
    $("#try-conv").value = "2026-11-27T11:00";
    runTry();
  });

  $("#val-order").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.valOrder = Number(b.dataset.value);
    renderValidation();
  });

  $("#d-generate").addEventListener("click", () => {
    const nLeads = Number($("#d-size").value);
    const seed = Math.max(1, Number($("#d-seed").value) || 42);
    const ds = generateDataset({ nLeads, seed });
    setData({ ...ds, label: `Sample · ${fmtInt(nLeads)} leads · seed ${seed}`, isSample: true });
  });

  $("#d-load").addEventListener("click", async () => {
    const tf = $("#d-touches").files[0];
    const lf = $("#d-leads").files[0];
    if (!tf || !lf) {
      $("#error").textContent = "Choose both touches.csv and leads.csv.";
      $("#error").classList.remove("hidden");
      return;
    }
    const touches = parseCsv(await tf.text());
    const leads = parseCsv(await lf.text());
    const missing = ["lead_id", "timestamp", "url"].filter((c) => !(touches[0] && c in touches[0]));
    if (missing.length || !(leads[0] && "lead_id" in leads[0])) {
      $("#error").textContent = `Unexpected columns. touches.csv needs lead_id, timestamp, url (missing: ${missing.join(", ") || "none"}); leads.csv needs lead_id, created_at and enrolled_at.`;
      $("#error").classList.remove("hidden");
      return;
    }
    touches.forEach((t) => (t.touch_type = (t.touch_type || "lead_submit").toLowerCase()));
    setData({ touches, leads, meta: {}, label: `${tf.name} · ${fmtInt(leads.length)} leads`, isSample: false });
  });

  document.querySelectorAll("[data-download]").forEach((b) => b.addEventListener("click", () => onDownload(b.dataset.download)));


}

async function loadReference() {
  try {
    const [a, b] = await Promise.all([fetch("data/reference.json"), fetch("data/js-results.json")]);
    if (a.ok && b.ok) {
      reference = await a.json();
      jsReference = await b.json();
    }
  } catch {
    reference = null;
  }
}

async function main() {
  $("#try-input").value = SAMPLE_JOURNEY;
  syncSettingsUi();
  showTab(activeTab);
  wire();
  await loadReference();
  const ds = generateDataset(DEFAULT_SAMPLE);
  setData({ ...ds, label: `Sample · ${fmtInt(DEFAULT_SAMPLE.nLeads)} leads · seed ${DEFAULT_SAMPLE.seed}`, isSample: true });
  $("#loading").remove();
}

main();
