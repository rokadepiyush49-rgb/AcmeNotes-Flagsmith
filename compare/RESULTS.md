# Parity check: fs-web-experiments vs the official SDK

Each Track 01 experiment was rebuilt as an fs-web-experiments experiment and the same simulated audience was sent through the script's event pipeline. Both columns are **computed by Flagsmith Experimentation**; the SDK column is what the original app recorded. Visitors are assigned by Flagsmith independently in each run, so numbers differ by sampling noise: the check is whether Flagsmith reaches the same conclusion.

Regenerate with `npm run compare` (written by compare/run.mjs).

## RepairWise: does a repair-vs-replace comparison get more people to repair?

- Recorded with the official SDK: RepairWise README, simulated run (official JS SDK, 600 visitors + 20-visitor trial); exposed control 257, comparison 306.
- fs-web-experiments run: 600 visitors (seed 2026), Flagsmith accepted 1088/1088 events; exposed control 277, comparison 267. Results as of 2026-11-28T18:45:20.763748Z.
- The variation is fully no-code: it only changes what the page shows.

| Metric | Pipeline | Control | Variation | Lift | 95% interval | Chance to beat control | Conclusion |
|---|---|---|---|---|---|---|---|
| Repair chosen (primary) | Official SDK (recorded) | 55.3% | 65.4% | +18.3% | +2.1% to +34.5% | 98.6% | higher |
| | fs-web-experiments | 52.0% | 68.9% | +32.6% | +14.1% to +51.0% | 100.0% | higher |
| Quote abandoned (guardrail) | Official SDK (recorded) | 27.6% | 27.8% | +0.5% | -26.4% to +27.5% | n/a | no clear difference |
| | fs-web-experiments | 27.4% | 27.7% | +1.0% | -26.6% to +28.6% | 47.1% | no clear difference |
| Replace chosen (informational) | Official SDK (recorded) | 17.1% | 6.9% | -59.9% | -79.7% to -40.1% | n/a | lower |
| | fs-web-experiments | 20.6% | 3.4% | -83.6% | -94.8% to -72.4% | 0.0% | lower |

- **Repair chosen**: same conclusion: yes; each lift inside the other run's interval: yes.
- **Quote abandoned**: same conclusion: yes; each lift inside the other run's interval: yes.
- **Replace chosen**: same conclusion: yes; each lift inside the other run's interval: no.

## Slotwise: can load-based delivery pricing move orders off peak?

- Recorded with the official SDK: Slotwise results/latest.json (official Node SDK, 820 shoppers); exposed control 412, load_priced 408.
- fs-web-experiments run: 820 visitors (seed 0), Flagsmith accepted 1771/1771 events; exposed control 401, load_priced 419. Results as of 2026-11-28T18:45:27.422365Z.
- The variation changes prices the app charges, so in production the app must read the variant; this run checks the event pipeline.

| Metric | Pipeline | Control | Variation | Lift | 95% interval | Chance to beat control | Conclusion |
|---|---|---|---|---|---|---|---|
| Off-peak slot chosen (primary) | Official SDK (recorded) | 23.3% | 42.6% | +83.0% | +44.9% to +121.2% | 100.0% | higher |
| | fs-web-experiments | 27.9% | 44.6% | +59.8% | +29.4% to +90.2% | 100.0% | higher |
| Contribution per shopper (₹, estimate) (secondary) | Official SDK (recorded) | ₹52.31 | ₹53.55 | +2.4% | -5.7% to +10.4% | 71.9% | no clear difference |
| | fs-web-experiments | ₹54.27 | ₹53.95 | -0.6% | -8.3% to +7.1% | 44.0% | no clear difference |
| Order placed (guardrail) | Official SDK (recorded) | 80.8% | 77.7% | -3.9% | -10.6% to +2.9% | 13.0% | no clear difference |
| | fs-web-experiments | 81.3% | 77.8% | -4.3% | -10.9% to +2.4% | 10.3% | no clear difference |

- **Off-peak slot chosen**: same conclusion: yes; each lift inside the other run's interval: yes.
- **Contribution per shopper (₹, estimate)**: same conclusion: yes; each lift inside the other run's interval: yes.
- **Order placed**: same conclusion: yes; each lift inside the other run's interval: yes.
