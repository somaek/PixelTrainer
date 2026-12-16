# Baroudeur Time-Gap Trend Refactor Plan

Refactors the Baroudeur breakaway meter so the sliding emblem, direction state, and catch countdown are driven purely by the accurate **Virtual Timing Mat time gap** over a **10-second rolling window**—eliminating hilly-course speed swings and wattage jitter.

---

## User Review & Critical Decisions

> [!IMPORTANT] All design decisions from Phase 1 are confirmed:

- **Rolling Window**: Measure gap growth or shrinkage over a **10-second rolling window** for calm, terrain-invariant tracking on climbs and rollers.
- **Header Rate Readout**: Replace the `km/h` speed delta with live **gap change rate** (e.g., `+4s/min`, `0s/min`, `-6s/min`).
- **Bottom Guidance Callout**: Show **gap-rate catch ETA and clear gap status only** (removing physics watt targets to eliminate jitter).

---

## 1. Overview & Core Concept

- **The Problem**: On rolling or mountainous courses, comparing raw breakaway speed against chaser speed swings wildly whenever one group hits a climb or descent before the other—even when the true time gap is completely steady.
- **The Solution**: Anchor the Baroudeur meter directly to the race's **Virtual Timing Mat** time gap (measuring when chasers cross the exact same road checkpoints the breakaway already passed) and track its rate of change over a rolling 10-second buffer.
- **Key Value**: Smooth, trustworthy, broadcast-grade breakaway feedback on every terrain—flat, rolling, or HC mountain climbs.

---

## 2. User Experience & Visual Design

### Active Meter Layout (4-Row Arcade HUD)
1. **Row 1 — Title & Direction**: `BAROUDEUR · [elapsed clock]` paired with explicit state text (`GROWING →`, `HOLDING GAP`, or `← SHRINKING`).
2. **Row 2 — Live Time Gap & Change Rate**:
   - Left: `← CHASE +0:42` (exact Virtual Timing Mat time gap).
   - Center: `HOLD GAP` equilibrium cue.
   - Right: Live signed gap change rate (`+4s/min`, `0s/min`, or `-6s/min`) in tabular monospace figures, color-paired with text state.
3. **Row 3 — Arcade Balance Track**:
   - Center gold line marks `0s/min` (steady time gap).
   - Your circular Baroudeur emblem smoothly glides right into the emerald zone as the gap grows (pegging at `+20s/min`) and left into the rose zone as the gap shrinks (pegging at `-20s/min`), with subtle lean and trailing speed streaks when pulling away.
   - Because gap samples accumulate during the 15-second arming phase, the 10-second trend window is already fully primed the instant the meter pops up.
4. **Row 4 — Clean Catch ETA & Break Status**:
   - Shrinking: `CAUGHT IN 3:20` (derived directly from current timing-mat gap divided by closing rate) or `CHASERS ON YOUR WHEEL!` when under 1.5s / 8m.
   - Holding: `HOLDING THE GAP`.
   - Growing: `EXTENDING THE LEAD`.
   - Right side retains compact breakaway and chaser rider counts (`SOLO · 18↓` or `3-MAN · 18↓`).

### Unchanged Behaviors Preserved
- Still arms after **15 seconds** off the front in Group 1 (`1–3` riders with chasers behind) with 0.6s anti-flicker grace.
- Still clears during Group Rides and Neutralized rollouts.
- Still wraps up with the 4.5-second **Won / Caught / Joined** outcome banner, sound cue, and Race Radio note (with activation radio text updated to remove wattage references).

---

## 3. Key Product Decisions & Trade-Offs

- **Virtual Timing Mat Gap Over Instantaneous Speed**:
  - *Chosen Approach*: Read the chasing group's exact timing-mat time gap (`gapToNextAheadSeconds` / lead chaser `liveTimeGapSec`) into a rolling 10-second sample ring buffer, computing `(gapNow - gap10sAgo) / elapsed * 60` smoothed gently via exponential damping.
  - *Why*: Timing mats compare both groups at the *same* elevation and gradient checkpoint, completely eliminating false "shrinking" spikes when you hit a climb ahead of the peloton.
- **Scale & Deadzone Calibration (`±20s/min` full scale, `±1.5s/min` hold deadzone)**:
  - *Chosen Approach*: Any drift within `±1.5s/min` (`±0.25s` over 10s) reads cleanly as `HOLDING GAP`; `±20s/min` reaches the track edge.
  - *Why*: Real cycling breakaways typically gain or lose 3–15 seconds per minute; this scale keeps normal tactical shifts clearly readable right in the middle of the track without pinning to the walls on minor noise.
- **Drop Watts From Baroudeur Readout**:
  - *Chosen Approach*: Remove instantaneous `holdWatts` / `growWatts` calculations and display purely gap-rate telemetry and catch ETA.
  - *Why*: Matches user preference for a clean, jitter-free breakaway gauge focused strictly on whether the gap is opening or closing.

---

## 4. Technical Architecture & Data Strategy

```
┌──────────────────────────────────────────────────────────────────────┐
│                   Virtual Timing Mat Group Gaps                      │
│   (Chaser Group gapToNextAheadSeconds / Rider liveTimeGapSec)        │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ every sim tick (including 15s arming)
                                   ▼
┌──────────────────────────────────────────────────────────────────────┐
│              10-Second Rolling Gap Sample Ring Buffer                │
│  • Appends { timeSec, gapSec } samples (~0.25s spacing, pruned >10s) │
│  • Computes gapRateSecPerMin = ((gapNow - gapOld) / dtWindow) * 60   │
│  • Smooths rate (exponential tau ~1.8s) -> eliminates micro-jitter   │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
           ┌───────────────────────┼───────────────────────┐
           ▼                       ▼                       ▼
┌────────────────────┐  ┌────────────────────┐  ┌──────────────────────┐
│  Balance Position  │  │  Direction & Rate  │  │   Gap-Rate Catch ETA │
│  rate / 20 s/min   │  │  • > +1.5: GROWING │  │  gapSec /            │
│  clamped [-1, +1]  │  │  • ±1.5: HOLDING   │  │  (-rate / 60)        │
│  -> Sliding Emblem │  │  • < -1.5: SHRINK  │  │  (shrinking only)    │
└────────────────────┘  └────────────────────┘  └──────────────────────┘
```

### Verification Plan
- Unit tests will verify terrain-invariant behavior on a hilly profile (breakaway slows on a climb while chasers remain faster on the flat, yet stable timing-mat gaps keep the indicator centered on `HOLDING GAP`), accurate `s/min` rate computation over the 10-second rolling window, finite catch ETA math when shrinking, and all existing arming/grace/outcome behaviors (`won`, `caught`, `joined`).
