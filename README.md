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

- **How it works**: a short, executive-friendly walkthrough with live headline numbers, how a journey is built, one lead credited four ways, why Markov, what changes from today, and the caveats.
- **Channel roles**: what each channel is best at. **Discovery** = the enquiry that created the lead (PRD lead type New); **Re-engagement** = enquiries from existing leads (Re-inquired, Reinitiated, Re-enabled, Reset; duplicates excluded); **Enrolment** = Markov share of enrolments. Shows the biggest sources per role, a role map with an index (share of the job ÷ share of all enquiries × 100), how often discovered leads and re-engaged journeys enrol, and cost per new lead / re-engagement / enrolment using the Budget planner's spend.
- **Budget planner**: for marketing managers. Enter spend per channel for the period (prefilled with sample figures, saved in the browser) to get cost per enrolment under the lead model (Markov, or U-shaped when Markov isn't stable) vs last touch, a Scale / Hold / Review suggestion per paid channel, and a "what if we move budget" estimate to size a test. WhatsApp, email and SMS are shown separately: their spend is a platform cost and they only reach existing leads, so they're left out of averages, actions and the what-if.
- **Overview**: credit by channel under each model, Markov removal effects, enquiries by lead type, leads by priority, the most common journeys, and notes on where the models disagree.
- **Lead explorer**: any lead's original source, journey first-touch and last-touch, lead type and priority, its timeline (including earlier journeys and failed captures) and the credit each enquiry gets.
- **Try your URLs**: paste a lead's enquiry URLs (`timestamp, url` per line) to see how each is mapped, typed and credited.
- **Stability check**: Markov on two halves of the data. If channel shares move by more than 5 points, there isn't enough data yet, so lead with U-shaped.
- **Validation**: the in-browser Markov and heuristic models compared with the reference [`ChannelAttribution`](https://pypi.org/project/ChannelAttribution/) Python package.
- **Downloads**: channel-level and lead-level JSON, plus the sample touch history and leads CSVs.

## Journey rules (from the AR report PRD)

- **An enquiry is a lead form submission.** Other rows in the touch history (calls, WhatsApp chats, chatbot…) are logged only and ignored. **The conversion is enrolment.**
- **Lead type** comes from the gap since the last non-duplicate enquiry: Duplicate ≤ 72 hours, Re-inquired 3–15 days, Reinitiated 16–45, Re-enabled 46–90, **Reset 91+ days**.
- **A Reset starts a new journey.** An enrolment is credited only to the journey it happened in, from the latest New/Reset enquiry up to enrolment. First touch in the models is the PRD's `ft_*` (journey first-touch), not the original source.
- **Duplicates stay in the journey** (they update last-touch) but don't restart the gap clock.
- **Unknown** enquiries (nothing captured) count for lead type and priority but are left out of the path.
- Journeys that started within 60 days of the export date are left out by default, because they haven't had time to enrol.
- Each lead also shows its PRD **priority** (P0–P4 / Dormant) as of the latest date in the data.

Settings: minimum journey age, Markov order 1–3, merging repeated enquiries, brand/non-brand split, and per-step or per-touch lead credit.

**Lead-level credit is a drill-down.** Each lead's credit adds up to 100%, split by its channels' removal effects. Added up across leads it does not equal the channel totals (single-channel leads give their channel 100%; channels that only appear alongside others get small slices), so budget numbers come from the channel totals. An optional switch scales each channel to force the two to match, but it is off by default because single leads then go well above or below 100%.

## Are these real models?

Yes. `src/models.js` implements ChannelAttribution's definitions:

- Markov builds a k-order transition graph with `(start)`, `(conversion)` and `(null)` states. It computes P(conversion | start), then removes each channel in turn and measures the drop. That drop is the removal effect, and credit is proportional to it. ChannelAttribution estimates these probabilities by simulation; this code solves the absorbing chain exactly.
- `scripts/reference_channelattribution.py` runs ChannelAttribution 2.2.5 on the same path table and fails if any channel's Markov share differs by more than 1 point, or if first or last touch differs at all. (ChannelAttribution has no U-shaped model; unit tests cover it.) Current result: at most **0.33 points** for Markov orders 1–3, and an exact match for first and last touch. CI runs this check on every push.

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

**Touch history** (the AR report PRD's DB table), one row per touch. Only `Enquiry` rows are used:

```
lead_id,touch_ts,touch_type,source,medium,campaign,content,term,reference_url,referrer_domain,click_id,ip_state
L-10001,2026-09-14T11:22:00+05:30,Enquiry,google,cpc,22500000001,,online mba,https://…/online-mba-lp?…&gclid=…,,Cj0KCQ…,Maharashtra
L-10001,2026-09-16T10:05:00+05:30,Call,,,,,,,,,Maharashtra
L-10001,2026-10-02T09:12:00+05:30,Enquiry,no utm parameters available,no utm parameters available,…,,https://…/online-mba,google.com,,Maharashtra
```

The UTM columns are used first; `reference_url` fills the gaps (for example, when the capture missed `utm_Medium`). A simpler file also works: `lead_id,timestamp,url,referrer`, one row per enquiry.

`leads.csv`, one row per lead, **including leads that never enrolled** (leave the date blank):

```
lead_id,university,created_at,enrolled_at
L-10001,univa,2026-09-14T11:22:00+05:30,2026-10-27T16:30:00+05:30
```

See `data/example-touch-history.csv` and `data/example-leads.csv` for 200 sample leads.

## How a URL becomes a channel

Parameter names are lower-cased first, so `utm_Medium` works, and unfilled placeholders such as `{gender}` are dropped. Then the first matching rule wins:

1. `gclid` / `gbraid` / `wbraid` (or a Google `click_id`) → Google Ads, even when `utm_source` is missing
2. `source = direct` → Direct
3. Aggregator / API partner (internshala, OPJ_WP_Leads, Blackboard…) → Aggregator / API
4. `utm_source` = whatsapp / email / sms → that owned channel
5. `utm_source` + `utm_medium` → Google Ads, Meta Ads, influencer, organic
6. Internal `media` param: `IGAW-Search` → Google Ads, `Instagram` → influencer. OTP statuses in `media` are ignored
7. `fbclid` (or a Meta `click_id`) → Meta Ads
8. Search-engine or social referrer → organic search or organic social; any other referrer → Referral sites
9. `no utm parameters available` with no referrer → Aggregator / API
10. Landing URL with no parameters and no referrer → Direct. Nothing captured at all → **Unknown** (left out of the path). Anything else → **Unmapped**, flagged for review

The internal `source` param is the university, not the traffic source. Campaign, ad group, keyword, program and landing page are kept as tags for drill-down. Add rules in `src/parse.js`.

## Project layout

```
index.html                 the app shell
assets/styles.css          design tokens (PostHog DESIGN.md via getdesign.md) + components
src/parse.js               URL → source / medium / channel + tags
src/pipeline.js            enquiries → lead types, journeys (PRD rules), merging → path table
src/models.js              Markov (k-order, removal effects) + heuristics
src/leadCredit.js          lead-level credit (drill-down) and optional scaling
src/synth.js               seeded synthetic data generator
src/charts.js              SVG bar charts
src/explainer.js           "How it works" executive tab
src/app.js                 UI
scripts/                   export + ChannelAttribution comparison
test/                      node:test unit tests
data/                      example touch history (200 leads) + reference results
```

## Caveats

- **The sample data is synthetic**, in the touch-history format: 10,000 leads, April–November 2026, with duplicates, returns at every gap, Resets, aggregator leads, ~1% failed captures and logged-only call rows. It has a known pattern: WhatsApp and email re-enquiries and influencer enquiries raise the chance of qualifying; WhatsApp and email re-enquiries after qualification raise the chance of enrolling; brand search mostly follows intent. Domains, IDs and campaign names are made up.
- **Markov shows dependence, not causation.** It still credits brand search that only shows up because the lead already intended to convert. Use holdout tests before moving budget.
- **Data quality matters more than the model.** Untagged WhatsApp links or overwritten sources give a confident but wrong answer from every model.

Design reference: [PostHog DESIGN.md on getdesign.md](https://getdesign.md/posthog/design-md).
