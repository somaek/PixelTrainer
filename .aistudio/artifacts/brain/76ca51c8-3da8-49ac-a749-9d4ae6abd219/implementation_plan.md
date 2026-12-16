# Gradual Gel Absorption & Tactical Feed Zone Fueling System

Refactors the in-race energy gel and feed zone system from a 30% instant refill to a physiological gut-absorption mechanic (`0.12` / 12% glycogen absorbed over 15 minutes of race time, reduced by 50% when burning W' above Critical Power), paired with a 2-gel pocket cap, 1-hour feed zone intervals with a `<= 125% CP` clean-pickup requirement, proactive AI fueling, and live HUD absorption telemetry.

## User Review & Critical Decisions

> [!IMPORTANT]
> The following design decisions incorporate your answers from the clarification questions alongside the specification requirements:

- **Confirmed Decision 1 (Feed Zone Clean Pickup Rule)**: Riders crossing a feed zone only collect their `+1` gel musette (capped at `2 / 2` max gels) if their current effort is at or below `125%` of their effective Critical Power (`power <= criticalPower * 1.25`). Attacking or sprinting through a feed zone above `125% CP` causes the rider to miss the musette pickup.
- **Confirmed Decision 2 (Player Fueling Control Modes)**:
  - **Manual Watts Mode**: Purely manual gel intake via the HUD **Take Gel** button or `[G]` hotkey.
  - **AI-Auto & Smart Trainer Modes**: The player rider automatically triggers gel intake using the proactive AI fueling rules, while still displaying the HUD gel counter, absorption indicator, and **Take Gel `[G]`** button so the player can manually trigger a gel at any valid time.
- **Confirmed Decision 3 (Early Podium Projection for Unfinished Riders)**: When the player finishes and clicks **PODIUM** while AI riders are still out on the course, each unfinished rider's projected time to the finish simulates both their remaining metabolic glycogen drain and any active `activeGelRemaining` gut absorption over that duration, and then discards any still-unabsorbed gut glycogen at the finish line before computing `endGlycogenPct` and `stageLoad`.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces instant carbohydrate restoration with a realistic gut-to-muscle glycogen absorption pipeline. Every rider starts a race or stage with `2 / 2` gels in their jersey pockets (`maxGels = 2`) and `0.0` unabsorbed gel in their gut (`activeGelRemaining = 0`). Consuming a gel moves `0.12` (12% glycogen equivalent) into the gut (`activeGelRemaining = 0.12`), where it absorbs over `900` race seconds (15 minutes at `0.8%` per minute) and drops to half speed (`0.5x`) whenever the rider pedals above Critical Power.
- **Target Audience / Persona**: Tactical cycling simulation players and Smart Trainer riders managing endurance pacing, breakaway nutrition, and multi-day Season Mode recovery.
- **Key Value**: Elevates fueling from a last-second panic button into a genuine tactical decision—rewarding riders who fuel early in the draft before climbs, time their gel consumption ahead of feed zones to avoid wasting a `2 / 2` pocket slot, and ease off full-gas attacks through feed zones to grab musettes cleanly.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Race / Stage Start**: Every rider initializes with `gels = 2`, `maxGels = 2`, `activeGelRemaining = 0`, and `gelAbsorptionDurationSec = 900`. The HUD cockpit displays two visual gel slot icons (`2/2`) alongside the glycogen meter.
  2. **Taking a Gel (`[G]` or HUD Button)**: When `gels > 0` and `activeGelRemaining === 0`, activating **Take Gel** decrements `gels` by 1 and sets `activeGelRemaining = 0.12`. The button transitions into an active absorption state (disabled against stacking), while the glycogen gauge displays a live trickling absorption bar and rate indicator (`1.0x` normal in the draft/sub-CP vs `0.5x` throttled when above CP).
  3. **Approaching & Crossing Feed Zones (~Every 60 Minutes of Race Time)**: AI riders holding `2 / 2` gels with `glycogenPct < 0.92` and `activeGelRemaining === 0` proactively take a gel before the feed zone so they can immediately restock back to `2 / 2`. Any rider crossing the feed zone at `<= 125% CP` receives `+1` gel (clamped at `2`); riders surging above `125% CP` miss the musette with race radio feedback.
  4. **Finish Line & Post-Stage Fatigue**: Upon crossing the finish line, `endGlycogenPct` is locked strictly to the rider's absorbed glycogen tank (`glycogenPercent / 100`). Any `activeGelRemaining` still sitting in the gut is discarded and cannot reduce `stageLoad` or bypass the `< 25%` overnight glycogen carry-over penalty.

- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Broadcast-grade arcade cycling telemetry consistent with the dark slate cockpit (`#121824` canvas, `#1A2234` control surfaces, `#2C3B59` structural borders).
  - *Color Palette & Mood*:
    - **Glycogen Tank Fill**: Emerald (`#34D399`) when healthy (`> 40%`), Amber (`#FBBF24`) when moderate (`16%–40%`), Crimson (`#E52521`) when critical (`<= 15%`).
    - **Pending Gut Absorption Overlay**: Translucent lime/cyan segment extending from the current glycogen fill edge to represent `activeGelRemaining` queued in the gut, paired with an explicit text rate label (`+12% → +1%` remaining; `0.5x >CP` warning badge when burning W').
    - **Gel Pocket Slots (`gels / 2`)**: Two crisp rectangular pocket slot indicators next to the action label (`[■][■] 2/2`, `[■][□] 1/2`, `[□][□] 0/2`) combined with numerical text so state is never conveyed by color alone.
  - *Typography & Hierarchy*: Monospace tabular numerals (`font-mono tabular-nums`) across all percentages, countdowns, and pocket ratios so digits never jitter during 60 FPS simulation updates.
  - *Interactive Feedback & Motion*: Compositor-friendly opacity/transform feedback on the active absorption bar and immediate audio/commentary confirmation on gel intake and feed zone pickups or high-speed drops.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Strict 1-Gel Gut Cap (`activeGelRemaining === 0`) Instead of Cooldown Stacking**
  - *Chosen Approach*: Gate gel consumption on `gels > 0 && activeGelRemaining <= 0` (eliminating the old 45-second timer cooldown and 30% instant spike).
  - *Why*: Enforces a mandatory 15-minute minimum window (at sub-CP effort) to absorb a full 12% gel, preventing players or AI from dumping multiple gels in the final kilometer to artificially erase post-stage fatigue.
  - *Alternatives Considered*: Allowing a second gel to overwrite or stack on top of an active gel was rejected because it undermines the anti-cheese finish-line requirement and gut absorption realism.

- **Decision 2: High-Intensity Absorption Penalty Tied Directly to Above-CP W' Depletion**
  - *Chosen Approach*: Whenever `power > criticalPower` (actively burning W' above CP), multiply the base absorption rate (`0.12 / 900` per second) by `0.5`.
  - *Why*: Mirrors physiological splanchnic blood-flow diversion during anaerobic efforts and rewards riders who take their gel while sheltered in the peloton before a decisive climb or attack.

- **Decision 3: 60-Minute Feed Zone Spacing & `<= 125% CP` Clean Pickup Threshold**
  - *Chosen Approach*: Update `GEL_INTERVAL_MINUTES` from `45` to `60` (~1 hour of estimated peloton ride time between feed zones) and check `rider.power <= rider.criticalPower * 1.25` when crossing each feed station meter mark.
  - *Why*: Aligns feed station density with the 2-gel pocket capacity and 15-minute absorption window, while creating tactical tension if a breakaway or attack surges directly through a feed zone.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```
┌────────────────────────────────────────────────────────────────────────────┐
│                        Rider Fueling State Model                           │
│  gels (0..2, init 2) · maxGels (2) · activeGelRemaining (0.0..0.12)        │
│  gelAbsorptionDurationSec (900) · glycogenPercent (0..100%)                │
└───────────────┬─────────────────────────────────────────┬──────────────────┘
                │                                         │
                ▼                                         ▼
┌───────────────────────────────────────┐ ┌──────────────────────────────────┐
│     Per-Tick Simulation Pipeline      │ │   Course & Feed Zone Analyzer    │
│  1. W' & Metabolic Glycogen Drain     │ │  • 60-min estimated intervals    │
│  2. Active Gel Gut Absorption Tick    │ │  • Crossing check at station m   │
│     • Base rate: (0.12 / 900) * dt    │ │  • If power <= 1.25 * CP:        │
│     • If power > CP: rate * 0.5       │ │      gels = min(2, gels + 1)     │
│     • Transfer to glycogen (cap 100%) │ │  • Else: missed pickup event     │
│  3. AI & Auto-Mode Proactive Fueling  │ └──────────────────────────────────┘
│     • glycogenPct < 0.75              │
│     • Pre-climb / Pre-feed-zone (2/2) │
└───────────────┬───────────────────────┘
                │
                ├───────────────────────────────┐
                ▼                               ▼
┌───────────────────────────────────────┐ ┌──────────────────────────────────┐
│      Race Cockpit HUD Overlays        │ │  Finish & Season Fatigue Model   │
│  • Gel Slots: [■][■] (gels / 2)       │ │  • Early Podium projection runs  │
│  • Glycogen bar + queued gut bar      │ │    remaining drain + absorption  │
│  • Take Gel [G] button (disabled      │ │  • Discard activeGelRemaining    │
│    while activeGelRemaining > 0)      │ │  • endGlycogenPct = tank only    │
│  • Visible in Manual, Auto & Trainer  │ │  • stageLoad & <25% carry-over   │
└───────────────────────────────────────┘ └──────────────────────────────────┘
```

### Data Model & State

- **Rider Fueling Fields**:
  - `gels: number` (synchronized with `gelsRemaining` for backwards compatibility with any saved snapshots; integer `0` to `2`, initialized to `2` at the start of every race/stage).
  - `maxGels: number` (constant `2`).
  - `activeGelRemaining: number` (float `0.0` to `0.12` representing unabsorbed glycogen fraction in the gut; `0.12` = 12.0 percentage points of glycogen).
  - `gelAbsorptionDurationSec: number` (constant `900` seconds).
- **Saved Ride & Stage Snapshots**:
  - Persist and restore `gels`, `maxGels`, `activeGelRemaining`, and `gelAbsorptionDurationSec` in mid-stage and single-ride save snapshots so pausing and resuming a race preserves active gut absorption.

### Interactive Component & State Mapping

1. **Consuming a Gel (`consumePlayerGel` & `tryConsumeAiGel`)**:
   - Validates `!rider.hasFinished`, `rider.gels > 0`, and `rider.activeGelRemaining <= 0`.
   - Sets `rider.gels -= 1` and `rider.activeGelRemaining = 0.12`.
   - Triggers the `🍌` status emoji and race radio message (`"Took an energy gel (12% absorbing over 15m, 1/2 gels left)"`).
2. **Per-Tick Gut Absorption (`stepGelAbsorption`)**:
   - Executed on every simulation sub-tick (`simDt`) for every rider (Player in Manual, AI-Auto, or Smart Trainer mode, plus all AI riders) where `rider.activeGelRemaining > 0`:
     - `isAboveCp = rider.power > rider.criticalPower`
     - `intensityFactor = isAboveCp ? 0.5 : 1.0`
     - `baseRatePerSec = 0.12 / (rider.gelAbsorptionDurationSec || 900)`
     - `absorbedFraction = Math.min(rider.activeGelRemaining, baseRatePerSec * intensityFactor * simDt)`
     - `rider.activeGelRemaining = Math.max(0, rider.activeGelRemaining - absorbedFraction)`
     - `rider.glycogenPercent = Math.min(100, rider.glycogenPercent + absorbedFraction * 100)`
   - If a bonked rider's absorbed `glycogenPercent` recovers above `5%` with `wPrimeBal > 0.25 * wPrimeMax` and `bonkTimer <= 0`, bonk state clears naturally as carbs reach the bloodstream.
3. **Proactive AI & Auto-Mode Fueling (`shouldAiConsumeGel`)**:
   - Requires `rider.gels > 0` and `rider.activeGelRemaining <= 0` (and skips inside the final 500m sprint dash when a slow-absorbing gel provides negligible benefit).
   - **Standard Threshold**: Consumes a gel when `glycogenPct < 0.75` (`glycogenPercent < 75`).
   - **Pre-Climb / High-Demand Trigger**: Consumes a gel when `glycogenPct < 0.85` (`glycogenPercent < 85`) if on or within 2 km of an upcoming climb (`gradient > 0.04`) or during an active breakaway/attack effort.
   - **Pre-Feed-Zone Pocket Optimization**: If the rider is holding `2` gels (`gels >= maxGels`), `activeGelRemaining === 0`, `glycogenPct < 0.90`, and is within `3.0 km` before the next feed zone, consumes 1 gel immediately so the upcoming feed zone pickup isn't wasted against the `2`-gel pocket cap.
4. **Early Podium Finish Projection & Anti-Cheese Settlement**:
   - When projecting remaining finish times for riders still on the course (`finalizeStageForTour` and `handleFinalizeCurrentSingleRace`), computes each unfinished rider's projected remaining time `remTimeSec` at their cruising power, steps their metabolic glycogen drain and `activeGelRemaining` absorption over `remTimeSec`, and then sets `activeGelRemaining = 0` at the finish line.
   - `endGlycogenPct` used in `calculateStageLoad` and `computeOvernightStartingGlycogenPct` reads strictly from `rider.glycogenPercent / 100`.
