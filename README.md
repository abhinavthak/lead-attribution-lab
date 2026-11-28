# Lead Attribution Lab

A working prototype for multi-touch lead attribution. It takes a CRM touch log (one row per touch, with the landing URL) and splits each conversion across channels with four models, side by side:

| Model | Question it answers |
|---|---|
| **Markov** (primary) | Which channels do conversions depend on? Removal effect from a transition graph of every journey, converting and not. |
| First touch | What brought the lead in? |
| Last touch | What made them act? |
| U-shaped | 40% first, 40% last, 20% shared by the middle steps. The fallback when there isn't enough data for Markov |

Everything runs in the browser. Nothing is uploaded.

## What's in the demo

- **Overview**: credit by channel under each model, Markov removal effects, the most common journeys, and auto-generated notes on where the models disagree.
- **Lead explorer**: any lead's timeline, its merged path, and the credit each touch gets under every model.
- **Try your URLs**: paste a lead's URL dump (`timestamp, url` per line) to see how each URL is mapped and credited.
- **Stability check**: Markov on two halves of the data. If channel shares move by more than 5 points, there isn't enough data yet.
- **Validation**: the in-browser Markov and heuristic models compared with the reference [`ChannelAttribution`](https://pypi.org/project/ChannelAttribution/) Python package.
- **Downloads**: channel-level and lead-level JSON, plus the sample CSVs.

**The conversion is enrolment, and every touch is an enquiry.** A lead lands on a page and submits the enquiry form, and the landing URL is recorded. There is no click or visit data, so WhatsApp, email and SMS only count when a message leads to a new enquiry. Counsellor calls are not modelled. Leads that never enrol are the failed journeys Markov learns from. Leads created within 60 days of the export date are left out by default, because they haven't had time to enrol yet.

Settings: minimum lead age, lookback window (default 120 days), re-engagement window, Markov order 1–3, merging repeated touches, brand/non-brand split, per-step or per-touch lead credit, and reconciling lead-level credit to the channel totals.

## Are these real models?

Yes. `src/models.js` implements ChannelAttribution's definitions:

- Markov builds a k-order transition graph with `(start)`, `(conversion)` and `(null)` states. It computes P(conversion | start), then removes each channel in turn and measures the drop. That drop is the removal effect, and credit is proportional to it. ChannelAttribution estimates these probabilities by simulation; this code solves the absorbing chain exactly.
- `scripts/reference_channelattribution.py` runs ChannelAttribution 2.2.5 on the same path table and fails if any channel's Markov share differs by more than 1 point, or if first or last touch differs at all. (ChannelAttribution has no U-shaped model; unit tests cover it.) Current result: at most **0.20 points** for Markov orders 1–3, and an exact match for first and last touch. CI runs this check on every push.

## Run it locally

```bash
python3 -m http.server 8765      # then open http://localhost:8765
npm test                         # unit tests (Node 20+)

# Optional: re-run the ChannelAttribution comparison
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
node scripts/export-paths.mjs
.venv/bin/python scripts/reference_channelattribution.py
```

No build step: plain HTML, CSS and ES modules.

## Using your own export

Load two CSVs from the sidebar.

`enquiries.csv`, one row per enquiry form submission:

```
lead_id,timestamp,url,referrer
L-10001,2026-09-14T11:22:00+05:30,https://…/online-bca-lp?utm_source=Google&gclid=…,
L-10001,2026-09-20T18:40:00+05:30,https://…/?utm_source=whatsapp&utm_medium=reengagement,
L-10001,2026-10-02T09:12:00+05:30,https://…/online-mba,https://www.google.com/
```

`referrer` is optional but worth capturing as a hidden form field: without it, an organic-search enquiry with no UTMs looks the same as a direct one. If the export has a `touch_type` column, rows marked `call` are ignored.

`leads.csv`, one row per lead, **including leads that never enrolled** (leave the dates blank). `created_at` is used for the minimum-lead-age filter. See `data/example-enquiries.csv` and `data/example-leads.csv` for 200 sample leads.

```
lead_id,university,created_at,enrolled_at
L-10001,univa,2026-09-14T11:22:00+05:30,2026-10-27T16:30:00+05:30
```

## How a URL becomes a channel

Parameter names are lower-cased first, so `utm_Medium` works, and unfilled placeholders such as `{gender}` are dropped. Then the first matching rule wins:

1. `gclid` / `gbraid` / `wbraid` → Google Ads (works even when `utm_source` is missing)
2. `utm_source` = whatsapp / email / sms → that owned channel
3. `utm_source` + `utm_medium` → Google Ads, Meta Ads, influencer, organic
4. Internal `media` param: `IGAW-Search` → Google Ads, `Instagram` → influencer
5. `fbclid` → Meta Ads
6. Search-engine or social referrer → organic search or organic social
7. No parameters and no referrer → direct. Anything else → **Unmapped**, flagged for review

The internal `source` param is the university, not the traffic source. Campaign, ad group, keyword, program and landing page are kept as tags for drill-down. Add rules in `src/parse.js`.

## Project layout

```
index.html                 the app shell
assets/styles.css          design tokens (PostHog DESIGN.md via getdesign.md) + components
src/parse.js               URL → source / medium / channel + tags
src/pipeline.js            touches → journeys (lookback, labels, merging) → path table
src/models.js              Markov (k-order, removal effects) + heuristics
src/leadCredit.js          lead-level credit and reconciliation
src/synth.js               seeded synthetic data generator
src/charts.js              SVG bar charts
src/app.js                 UI
scripts/                   export + ChannelAttribution comparison
test/                      node:test unit tests
data/                      example export (200 leads) + reference results
```

## Caveats

- **The sample data is synthetic**: 10,000 leads, April–November 2026. It has a known pattern: WhatsApp and email re-enquiries and influencer enquiries raise the chance of qualifying; WhatsApp and email re-enquiries after qualification raise the chance of enrolling; brand search mostly follows intent. Domains, IDs and campaign names are made up.
- **Markov shows dependence, not causation.** It still credits brand search that only shows up because the lead already intended to convert. Use holdout tests before moving budget.
- **Data quality matters more than the model.** Untagged WhatsApp links or overwritten sources give a confident but wrong answer from every model.

Design reference: [PostHog DESIGN.md on getdesign.md](https://getdesign.md/posthog/design-md).
