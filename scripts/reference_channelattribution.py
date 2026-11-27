"""Run the reference ChannelAttribution package on data/paths.csv and compare
it with this repo's JavaScript models (data/js-results.json).

Writes data/reference.json, which the demo's Validation tab reads.
Exits non-zero if any channel's Markov share differs by more than TOLERANCE
percentage points, or any heuristic differs at all.

Usage:  python scripts/reference_channelattribution.py
"""

import json
import sys

import pandas as pd
import ChannelAttribution as ca

TOLERANCE_PP = 1.0  # ChannelAttribution's Markov estimate is simulation-based

paths = pd.read_csv("data/paths.csv")
with open("data/js-results.json") as f:
    js = json.load(f)

total = paths["total_conversions"].sum()
from importlib.metadata import version
reference = {"package": f"ChannelAttribution {version('ChannelAttribution')}", "total_conversions": int(total)}
failures = []


def shares(d):
    s = sum(d.values())
    return {k: v / s * 100 for k, v in d.items()} if s else {}


for order in (1, 2, 3):
    res = ca.markov_model(
        paths, "path", "total_conversions", var_null="total_null",
        order=order, out_more=True, nsim_start=1e6, seed=1, verbose=False, flg_pro=False,
    )
    markov = dict(zip(res["result"]["channel_name"], res["result"]["total_conversions"]))
    re_ = dict(zip(res["removal_effects"]["channel_name"], res["removal_effects"]["removal_effect"]))
    reference[f"order_{order}"] = {"markov": markov, "removal_effects": re_}
    ref_s, js_s = shares(markov), shares(js[f"order_{order}"]["markov"])
    worst = max(abs(ref_s.get(c, 0) - js_s.get(c, 0)) for c in set(ref_s) | set(js_s))
    reference[f"order_{order}"]["max_share_diff_pp"] = worst
    print(f"Markov order {order}: max share difference {worst:.3f} pp")
    if worst > TOLERANCE_PP:
        failures.append(f"markov order {order}: {worst:.3f} pp")

h = ca.heuristic_models(paths, "path", "total_conversions", flg_pro=False)
for col, key in (("first_touch", "first"), ("last_touch", "last"), ("linear_touch", "linear")):
    ref = dict(zip(h["channel_name"], h[col]))
    reference[key] = ref
    worst = max(abs(ref.get(c, 0) - js[key].get(c, 0)) for c in set(ref) | set(js[key]))
    print(f"{key}: max difference {worst:.6f} conversions")
    if worst > 1e-6:
        failures.append(f"{key}: {worst}")

with open("data/reference.json", "w") as f:
    json.dump(reference, f, indent=2)

if failures:
    print("FAIL:", "; ".join(failures))
    sys.exit(1)
print("OK: JavaScript models match ChannelAttribution")
