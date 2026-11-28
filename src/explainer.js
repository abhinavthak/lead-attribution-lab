// "How it works" tab: a short, executive-friendly walkthrough. Numbers are
// computed live from whatever data is loaded, so the story always matches
// the rest of the app.

import { channelLabel } from "./parse.js";
import { LEAD_TYPES, toSteps, pathTable } from "./pipeline.js";
import { touchCredits } from "./leadCredit.js";
import { markovModel } from "./models.js";

const OWNED = ["whatsapp", "email", "sms"];
const pct = (v, d = 0) => `${(v * 100).toFixed(d)}%`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// The example journey used to show "one lead, four answers".
const EXAMPLE = ["meta_paid_social", "whatsapp", "google_cpc"];

// Same check as the Stability tab: Markov on two random halves of the leads.
// If any channel's share moves by more than 5 points, there isn't enough data.
function stabilityCheck(r, order) {
  const hash = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const a = markovModel(pathTable(r.journeys.filter((j) => hash(j.lead_id) % 2 === 0)), order);
  const b = markovModel(pathTable(r.journeys.filter((j) => hash(j.lead_id) % 2 === 1)), order);
  let worst = 0;
  for (const c of new Set([...Object.keys(a.shares), ...Object.keys(b.shares)])) {
    worst = Math.max(worst, Math.abs((a.shares[c] ?? 0) - (b.shares[c] ?? 0)));
  }
  return { worst, stable: worst <= 0.05 };
}

function shareOf(r, model, channels) {
  const total = r.markov.totalConversions || 1;
  return channels.reduce((a, c) => a + (r.credit[model][c] ?? 0), 0) / total;
}

export function renderExplainer(el, r, { isSample, validationGap, markovOrder = 1 }) {
  const enrolled = r.journeys.filter((j) => j.converted);
  const multi = enrolled.filter((j) => new Set(j.steps.map((s) => s.channel)).size > 1).length;
  const paidSearch = r.channels.filter((c) => c.startsWith("google_cpc"));
  const lastPaid = shareOf(r, "last", paidSearch);
  const markovPaid = shareOf(r, "markov", paidSearch);
  const nurtureMarkov = shareOf(r, "markov", OWNED);
  const nurtureFirst = shareOf(r, "first", OWNED);
  const existing = r.types.paidTotal ? (r.types.paidTotal - r.types.paid.new) / r.types.paidTotal : 0;

  // Example lead, credited by each model with the current removal effects.
  const touches = EXAMPLE.map((channel) => ({ channel, tags: {} }));
  const journey = { touches, steps: toSteps(touches, true), converted: true };
  const models = [
    { id: "first", label: "First touch", says: "The ad that found them gets everything." },
    { id: "last", label: "Last touch", says: "The click right before enrolling gets everything." },
    { id: "ushaped", label: "U-shaped", says: "First and last get 40% each; the middle shares 20%." },
    { id: "markov", label: "Markov", says: "Each channel gets credit for how much enrolments depend on it." },
  ].map((m) => ({ ...m, credits: touchCredits(journey, m.id, r.markov.removalEffects, "step") }));

  const stability = stabilityCheck(r, markovOrder);
  const nurtureU = shareOf(r, "ushaped", OWNED);
  const uExample = models.find((m) => m.id === "ushaped").credits;
  const lead = stability.stable
    ? `<div class="callout ok ex-verdict"><b>✓ Lead with Markov.</b> On this data, Markov gives the same answer on two random halves of the leads (shares move by at most ${(stability.worst * 100).toFixed(1)} points). Show U-shaped beside it as a check.</div>`
    : `<div class="callout warn ex-verdict"><b>! Lead with U-shaped for now.</b> On this data, Markov's answer changes between two random halves of the leads (by up to ${(stability.worst * 100).toFixed(1)} points), so there isn't enough history yet. Treat Markov as directional.</div>`;

  const topRemoval = Object.entries(r.markov.removalEffects).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const sampleNote = isSample
    ? `<span class="badge badge-grey">Numbers below come from the sample data</span>`
    : `<span class="badge badge-blue">Numbers below come from your uploaded data</span>`;

  el.innerHTML = `
  <section class="card ex-hero">
    <div class="eyebrow">Lead attribution · AR report</div>
    <h1 class="ex-title">Which channels actually lead to enrolments?</h1>
    <p class="ex-lede">Today each lead keeps the channel it was created with, and every later enquiry is invisible. This tracks <b>every enquiry</b> a lead makes and gives each channel credit for how much enrolments depend on it.</p>
    <div style="margin-top:14px">${sampleNote}</div>
    <div class="ex-stats">
      <div class="ex-stat"><div class="ex-num">${pct(enrolled.length ? multi / enrolled.length : 0)}</div><div class="ex-cap">of enrolled leads came through <b>2 or more channels</b>. One channel can't take all the credit.</div></div>
      <div class="ex-stat"><div class="ex-num">${pct(lastPaid)} → ${pct(markovPaid)}</div><div class="ex-cap">Google Ads' share of enrolments on <b>last touch</b> vs when the <b>whole journey</b> counts.</div></div>
      <div class="ex-stat"><div class="ex-num">${pct(nurtureFirst)} → ${pct(nurtureMarkov)}</div><div class="ex-cap">WhatsApp, email and SMS: invisible on <b>first touch</b>, visible once the journey counts.</div></div>
      <div class="ex-stat"><div class="ex-num">${pct(existing)}</div><div class="ex-cap">of paid enquiries came from leads <b>we already had</b>. Today they look like new acquisitions.</div></div>
    </div>
  </section>

  <section class="card">
    <h2>How a journey is built</h2>
    <ol class="ex-steps">
      <li><span class="ex-step-n">1</span><h3>Every enquiry is recorded</h3><p>Each time a lead fills in the enquiry form, we keep the time and the page they came in on. Nothing is overwritten.</p></li>
      <li><span class="ex-step-n">2</span><h3>The link tells us the channel</h3><p>A Google ad click, a WhatsApp link, an organic search: the tracking on the landing page says which channel brought them.</p></li>
      <li><span class="ex-step-n">3</span><h3>Enquiries form a journey</h3><p>How long a lead was away decides what a return means. After 91+ days away, a new journey starts.</p></li>
      <li><span class="ex-step-n">4</span><h3>Enrolment closes it</h3><p>Journeys that end in enrolment are compared with those that don't. Both are needed to tell what works.</p></li>
    </ol>
    <div class="ex-ruler-wrap">
      <div class="eyebrow" style="margin-bottom:8px">When a lead comes back, the gap decides the lead type (from the AR report PRD)</div>
      <div class="ex-ruler">${LEAD_TYPES.filter((t) => t.id !== "new").map((t) => `<div class="ex-r ex-r-${t.id}"><b>${t.label}</b><small>${t.rule}</small></div>`).join("")}</div>
      <p class="small muted" style="margin-top:8px">Every return except a Duplicate puts the lead back to priority P0. A Reset starts a fresh journey, so an enrolment is credited only to the journey it came from.</p>
    </div>
  </section>

  <section class="card">
    <h2>One lead, four answers</h2>
    <p class="muted" style="margin-bottom:16px">The same journey, credited four ways.</p>
    <div class="path" style="margin-bottom:18px">${EXAMPLE.map((c) => `<span class="chip">${esc(channelLabel(c))}</span>`).join('<span class="arrow">→</span>')}<span class="arrow">→</span><span class="end badge-green">Enrolled</span></div>
    <div class="table-wrap"><table class="ex-table">
      <thead><tr><th>Model</th>${EXAMPLE.map((c) => `<th class="num">${esc(channelLabel(c))}</th>`).join("")}<th>In plain words</th></tr></thead>
      <tbody>${models
        .map(
          (m) => `<tr class="${m.id === "markov" ? "ex-hl" : ""}"><td><b>${m.label}</b></td>${m.credits
            .map((v) => `<td class="num"><div class="ex-bar"><span style="width:${Math.round(v * 100)}%"></span></div>${pct(v)}</td>`)
            .join("")}<td class="small">${m.says}</td></tr>`,
        )
        .join("")}</tbody>
    </table></div>
    <p class="small muted" style="margin-top:10px">Markov's split uses what it learned from all ${r.journeys.length.toLocaleString("en-IN")} leads, so it changes with the data. The other three are fixed rules.</p>
  </section>

  <section class="card">
    <h2>Why Markov is the main answer</h2>
    <div class="grid-2" style="align-items:start">
      <div class="prose">
        <p>Markov compares the journeys that ended in enrolment with the ones that didn't. For each channel it asks one question:</p>
        <p class="ex-quote">“If this channel disappeared from every journey, how many enrolments would we lose?”</p>
        <p>The bigger the loss, the more credit the channel gets. First and last touch stay on screen as reference points, because they are the numbers people already know.</p>
      </div>
      <div>
        <div class="eyebrow" style="margin-bottom:8px">Biggest losses if a channel disappeared</div>
        <ul class="ex-loss">${topRemoval
          .map(([c, v]) => `<li><span>${esc(channelLabel(c))}</span><b>−${pct(v)}</b><small>of enrolments</small></li>`)
          .join("")}</ul>
        <p class="small muted" style="margin-top:8px">Checked against the open-source <code>ChannelAttribution</code> package: ${validationGap === null ? "see the Validation tab." : `results match within ${(validationGap * 100).toFixed(1)} percentage points (see Validation).`}</p>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>U-shaped: the fallback</h2>
    <p class="muted" style="margin-bottom:16px">A fixed rule that needs no history. Used when there aren't enough enrolments for Markov to give a stable answer, and as a sanity check beside it.</p>
    <div class="grid-2" style="align-items:start">
      <div>
        <div class="eyebrow" style="margin-bottom:8px">The rule</div>
        <div class="ex-ushape" role="img" aria-label="U-shaped split: 40% to the first channel, 20% shared by the middle, 40% to the last">
          <div style="flex:40"><b>40%</b><small>First channel</small></div>
          <div style="flex:20"><b>20%</b><small>Shared by the middle</small></div>
          <div style="flex:40"><b>40%</b><small>Last channel</small></div>
        </div>
        <ul class="ex-list small-list">
          <li>Only two channels: <b>50% each</b>. Only one: <b>100%</b>.</li>
          <li>Back-to-back enquiries from the same channel count once, as in every model.</li>
        </ul>
        <div class="eyebrow" style="margin:18px 0 8px">On the example lead</div>
        <div class="path">${EXAMPLE.map((c, i) => `<span class="chip">${esc(channelLabel(c))} · <b>${pct(uExample[i])}</b></span>`).join('<span class="arrow">→</span>')}</div>
      </div>
      <div>
        <div class="eyebrow" style="margin-bottom:8px">Good at</div>
        <ul class="ex-list small-list">
          <li><b>Works from day one.</b> No history needed, so it's usable right after release.</li>
          <li><b>Easy to explain.</b> The same split for every lead.</li>
          <li><b>Credits both ends.</b> The channel that found the lead and the one that closed it.</li>
        </ul>
        <div class="eyebrow" style="margin:16px 0 8px">Falls short on</div>
        <ul class="ex-list small-list">
          <li><b>The split is a convention, not measured.</b> 40/20/40 is the same whether a channel mattered or not.</li>
          <li><b>The middle gets squeezed.</b> On this data U-shaped gives WhatsApp, email and SMS ${pct(nurtureU)}, while Markov gives them ${pct(shareOf(r, "markov", OWNED))}.</li>
          <li><b>Can't tell which channels drive enrolment,</b> only where they sit in the journey.</li>
        </ul>
      </div>
    </div>
    <div class="eyebrow" style="margin:20px 0 8px">Which to lead with today</div>
    ${lead}
  </section>

  <section class="card">
    <h2>What changes from today</h2>
    <div class="table-wrap"><table>
      <thead><tr><th></th><th>Today</th><th>With this</th></tr></thead>
      <tbody>
        <tr><td><b>Channel on a lead</b></td><td>Saved once at creation, never updated</td><td>Original, first-touch and last-touch, plus every enquiry in between</td></tr>
        <tr><td><b>Returning leads</b></td><td>Invisible, or a sales disposition</td><td>Typed by how long they were away, with a P0–P4 priority for sales</td></tr>
        <tr><td><b>Credit for enrolment</b></td><td>The channel at creation only</td><td>Shared across the journey that led to enrolment</td></tr>
        <tr><td><b>Nurture (WhatsApp, email, SMS)</b></td><td>No credit</td><td>Credited when a message leads to an enquiry</td></tr>
      </tbody>
    </table></div>
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>Read with care</h2>
      <ul class="ex-list">
        <li><b>It shows dependence, not cause.</b> A brand search right before enrolling gets credit even if the lead had already decided. Test with holdouts before moving budget.</li>
        <li><b>Nurture is a minimum.</b> A WhatsApp message that was read but didn't lead to an enquiry can't be seen.</li>
        <li><b>Budget numbers are channel totals.</b> Per-lead credit explains a single journey; it isn't meant to be added up.</li>
        <li><b>It needs history.</b> Tracking starts at release with no backfill, so expect 4–6 months before Markov is reliable. The Stability check says when.</li>
      </ul>
    </section>
    <section class="card">
      <h2>What it needs from us</h2>
      <ul class="ex-list">
        <li><b>The touch-history export</b> from the AR report PRD, one row per enquiry, plus enrolment dates.</li>
        <li><b>Referrer and click ID captured</b> on every enquiry, so organic search and ad clicks aren't mistaken for Direct.</li>
        <li><b>Tracking on every link we send</b>: WhatsApp, email and SMS links tagged with UTMs.</li>
      </ul>
    </section>
  </div>

  <div class="btn-row" style="justify-content:flex-end">
    <a class="btn btn-secondary" href="#leads" data-goto="leads">Explore a lead</a>
    <a class="btn btn-primary" href="#overview" data-goto="overview">See the full results</a>
  </div>`;
}
