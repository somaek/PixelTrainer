# Paceline Wheel-Lock & Position-Based Rotate-Off Overhaul

Overhaul paceline discipline and turn rotations so following riders lock cleanly onto the puller's wheel instead of floating side-by-side, and replace the fixed 5-second rotate-off timer with a wide, wind-aware peel-off that feathers the brakes smoothly and slots automatically behind the last working rider without ever getting dropped.

## User Review & Critical Decisions

> [!IMPORTANT]
> All three core behavioral choices were confirmed during clarification and drive this design directly. Please review the plan and confirm if you would like any adjustments before implementation begins.

- **Confirmed — Peel-Off Side**: Rotating-off riders swing really wide **away from the wind or opposite the working line** so they never drop back through the sheltered echelon or crowd the incoming puller.
- **Confirmed — Player Rotate-Off Control (No 5s Timer)**: Triggering Rotate Off automatically **swings the player wide, eases power / feathers the brakes safely, and slots behind the last working rider** across both Auto and Manual/Trainer modes—with zero fixed 5-second cutoff and full anti-drop speed matching. Pressing Rotate Off (`[O]`) again or launching an attack immediately cancels and merges back in.
- **Confirmed — Paceline Alignment**: Working pacelines hold **strict single-file alignment directly on the puller's wheel** under normal conditions, introducing a **slight diagonal echelon stagger only when crosswind is present**.
- **Recommended Default — Wide Peel-Off Corridor**: On full-width tarmac, rotating-off riders swing **~2.0–2.35 m** clear of the working line (scaling smoothly down on narrow cobbles or two-way split roads so riders stay cleanly on the asphalt).

---

## 1. Overview & Core Concept

- **What It Does**: Fixes both sides of paceline realism—**staying on the wheel** while following, and **peeling off decisively** when finishing a pull. Following riders (including 2-rider breakaways like the red/blue pair) actively ease into the puller's slipstream and track directly behind their rear tire rather than hanging abreast in the wind. When any rider—AI or player—rotates off the front, they swing visibly wide across the road, shed speed smoothly (feathering brakes if coasting isn't enough), match pace right before reaching the rear wheel of the last working rider, and tuck cleanly into draft ahead of any sit-in slackers.
- **Target Audience / Persona**: Road cycling fans and indoor trainer/tactical players riding small breakaways, team chase trains, and group-ride pacelines who expect authentic peloton movement and crisp, readable rotations.
- **Key Value**: Eliminates the frustrating "riding half-side-by-side in the wind" artifact, makes rotating off feel effortless and physically believable regardless of group size (2 riders vs. 8 riders), and prevents accidental mid-pack merges or getting dropped off the back while rotating.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Following in a Working Paceline (2–8+ Riders)**:
   - Under calm or headwind/tailwind conditions, every working follower aligns directly behind the rear wheel ahead in a crisp **single-file line**.
   - If a follower momentarily creeps up abreast of the active puller (within one bike length or out in open wind), they automatically ease off just enough to drop behind the puller's rear wheel and slide straight into the slipstream—never hanging parallel beside the puller.
   - When a meaningful **crosswind** is active, the shared 3D wake shifts slightly leeward and followers automatically step into a subtle, authentic **echelon stagger** along the sheltered side of the road.

2. **Rotating Off the Front (AI & Player — No Fixed Timer)**:
   - **Swing Wide**: The finishing puller immediately swings **really wide** (~2.0–2.35 m laterally on open road, clamped cleanly inside narrow/two-way edges) toward the open side away from the wind or opposite the working line.
   - **Dynamic Drop-Back with Brake Feathering**: Instead of counting down 5 seconds at a sluggish `-2 km/h`, the rider computes their live distance to the rear wheel of the **last working rider** (ahead of sit-in slackers) and smoothly eases off—applying progressive brake feathering when coasting alone won't shed enough speed on flats or descents.
   - **Anti-Drop Speed Match & Tuck-In**: Within ~2.5 m of the target wheel, brakes release and the rider smoothly matches the target rider's speed (applying gentle catch-up power if they overshoot slightly behind) before sliding laterally onto the target wheel and resuming `'following'`.
   - **Instant Player Overrides**: Pressing `[O]` (or clicking the Rotate Off button) again cancels rotation and merges back immediately; surging into an attack also cleanly cancels rotation.

3. **HUD & Interactive Feedback**:
   - **No More `5.0s` Countdown**: The existing Target Wattage Meter and compact HUD pills keep their current dark glassmorphism telemetry aesthetic (`--background`, amber/cyan/emerald status tokens, tabular numerals), replacing the fixed `5.0s` timer text with live position-based slotting feedback:
     - Headline: `ROTATING OFF · SWINGING WIDE`
     - Live target & distance/progress readout: `Slotting behind [Last Working Rider] · 4.2m · 62%` (plus `(ahead of slackers)` when cutting in ahead of non-working riders)
     - Dynamic action status chip: displays `FEATHERING BRAKES`, `MATCHING PACE`, or `TUCKING IN ✓` as the rider progresses through the maneuver, with `[O] Merge Now` always available.
   - **Zero Unnecessary Visual Clutter**: Preserves existing HUD layout, typography, and component spacing while making rotation progress genuinely accurate.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Position-Driven Rotate-Off State Machine (Removing the 5-Second Timer)**
  - *Chosen Approach*: Drive rotation completion strictly from physical position relative to the last working rider's rear wheel plus matched speed, with an automatic anti-drop floor that accelerates back to group speed if the rider ever falls past the target wheel. Retain only a generous emergency timeout (~25 s) or group-dissolve guard so a rider can never get permanently stuck.
  - *Why*: Dropping behind 1 rider in a 2-up breakaway takes ~2–3 seconds, whereas dropping behind 6 working riders in an 8-man chase takes ~8–12 seconds. A fixed 5-second timer always cuts in too early in larger groups or lingers too long in 2-rider pairs.
  - *Alternatives Considered*: Scaling a timer by group size—rejected because climbs, descents, and varying group speeds make time-based estimates drift away from actual wheel positions.

- **Decision 2: Active Brake Feathering with Strict Anti-Drop Protection**
  - *Chosen Approach*: During drop-back, regulate a distance-tapered speed delta (`-3.5` to `-5.5 km/h` while well ahead of the target slot, tapering smoothly to `0 km/h` right at the rear wheel), allowing gentle physics braking deceleration when coasting/aero drag isn't enough—and immediately matching/boosting back to target wheel speed once within slotting range or if the rider drifts behind the tail.
  - *Why*: On fast flats or slight descents, simply capping watts at 45–50% CP barely slows a rider down, causing them to hang next to the puller. Progressive brake feathering drops them cleanly into the slot, while the distance-tapered speed match guarantees they never get popped off the back.
  - *Alternatives Considered*: Coasting at 0 W only—rejected because on descents and fast flats 0 W still doesn't shed speed fast enough relative to the paceline.

- **Decision 3: Eliminating Side-by-Side Self-Sabotage in 3D Positioning & Power Control**
  - *Chosen Approach*: Fix all four causes of riders floating abreast of the puller together:
    1. Exclude upstream wheels ahead from the lateral peer-collision penalty when scoring draft candidates so the puller's own wheel isn't penalized when close.
    2. Keep single-file paceline followers in Column A (suppressing premature Column B side-by-side overflow and longitudinal-proximity lateral shoves against the wheel they are drafting).
    3. Add "abreast of puller" ease-back power regulation to working paceline followers (matching what sit-in drafters do) and ensure only the active puller carries the wind-facing pulling flag.
    4. Feed active crosswind skew into both 3D aerodynamic wake calculation and 3D lane selection so calm roads stay strictly single-file while crosswinds naturally create a gentle echelon stagger.
  - *Why*: Fixing only 3D lane targeting without fixing longitudinal ease-back—or vice versa—still leaves riders stuck beside each other whenever longitudinal gaps compress below ~2 meters.
  - *Alternatives Considered*: Hard-snapping followers onto the puller's exact coordinates—rejected because it causes unnatural visual teleporting and defeats smooth steering/passing dynamics.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Data Flow Diagram

```text
┌───────────────────────────────────────────────────────────────────────────┐
│                      Weather & Course Heading Context                     │
│        (Wind speed + crosswind component -> signed crosswindSkew)         │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │
        ┌───────────────────────┴────────────────────────┐
        ▼                                                ▼
┌──────────────────────────────┐        ┌──────────────────────────────────┐
│  Paceline & Rotation Engine  │        │    3D Spatial & Wake Solver      │
│                              │        │                                  │
│ 1. Turn ownership & queue    │───────▶│ 1. Single-file Column A lock     │
│    (strict single active     │        │    (crosswind-only echelon skew) │
│     puller per working line) │        │ 2. Puller excluded from peer     │
│ 2. Abreast-of-puller ease    │        │    overlap penalty when drafting │
│    for ALL paceline followers│        │ 3. Wide peel-off corridor        │
│ 3. Position-driven Rotate-Off│        │    (~2.0-2.35m away from wind /  │
│    state machine:            │        │     opposite working line)       │
│    [SWING_WIDE & BRAKE]      │        │ 4. Smooth lateral tuck-in once   │
│      -> [MATCH_PACE]         │        │    rear wheel of target cleared  │
│      -> [TUCK_IN -> FOLLOW]  │        └────────────────┬─────────────────┘
│    + Anti-drop speed floor   │                         │
└──────────────┬───────────────┘                         │
               │                                         ▼
               │                         ┌─────────────────────────────────┐
               │                         │ 3D Aerodynamic Draft & Soft     │
               │                         │ Wheel Lock (synced lane & dist) │
               │                         └────────────────┬────────────────┘
               ▼                                          │
┌─────────────────────────────────────────────────────────┴────────────────┐
│                 Player Physics & Live Telemetry HUD                      │
│  • Auto & Manual/Trainer Rotate-Off: auto brake-feather + anti-drop match│
│  • HUD Meter & Compact Pill: live target wheel, gap (m), progress %,     │
│    and phase chip (Swinging Wide / Feathering Brakes / Matching Pace)    │
└──────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State

- **Per-Rider Rotation State**:
  - `pacelinePhase`: `'pulling' | 'rotating-off' | 'following' | 'solo'`
  - `rotateOffTargetRiderId`: live ID of the last working rider (ahead of sit-in slackers) or group tail (if sit-in / group ride)
  - `rotateOffInitialGapMeters`: captured starting longitudinal distance to the target slot for smooth `0–100%` progress reporting
  - `rotateOffStage`: `'swing-out' | 'braking' | 'matching' | 'tucking'` (lightweight status for physics regulation and HUD feedback; replaces countdown-driven completion)
  - `rotateOffSide`: `-1 | 0 | 1` latched when peeling off (away from wind or opposite the working line) so the dropping rider holds one decisive wide channel until clearing the target wheel
  - `rotateOffElapsedSec`: elapsed safety counter (used only for extreme stuck-rider fallback, never a 5-second cutoff)

- **Shared Crosswind Parameter**:
  - `crosswindSkew` (signed lateral wake shift per meter of gap): `0` when crosswind is negligible (enforcing crisp single-file drafting), ramping gently only during genuine crosswinds to tilt both the aerodynamic wake cone and the 3D echelon stagger in exact lockstep.

### Interactive Component & State Mapping

- **Rotate Off Trigger (`[O]` / HUD Button / Automatic End-of-Pull)**:
  - *Start*: Hands `activePullerId` immediately to the next in-line rider, resolves `rotateOffTargetRiderId` (last working rider ahead of slackers), latches wide `rotateOffSide` away from wind / opposite working line, sets `pacelinePhase = 'rotating-off'`, and initializes `rotateOffInitialGapMeters`.
  - *Cancel / Early Merge*: Pressing `[O]` while rotating off, launching an attack, or group dropping to solo immediately resets rotation fields, releases any brake feathering, and transitions cleanly back to `'following'` / `'solo'`.
- **Per-Tick Rotation Speed & Braking Controller (Player & AI)**:
  - Continuously re-evaluates the live `targetRider` (so if another working rider drops back or attacks mid-rotation, the target updates seamlessly).
  - Computes `slotDist = targetRider.distance - (BIKE_LENGTH + 0.35)` and `gapToSlot = rider.distance - slotDist`.
  - **Far / Dropping (`gapToSlot > 2.2 m`)**: Targets `targetRider.speed - dropDelta` (`1.0–1.55 m/s`, i.e., `~3.6–5.5 km/h` slower, scaled by `gapToSlot`), dropping watts to coast and feathering smooth braking deceleration (`up to ~2.4 m/s²`) when needed.
  - **Approaching (`0 < gapToSlot <= 2.2 m`)**: Linearly tapers `dropDelta` toward `0`, releasing brakes smoothly so arrival speed matches `targetRider.speed`.
  - **Anti-Drop Guard (`gapToSlot <= 0` or `rider.speed < targetRider.speed - 0.6 m/s` near tail)**: Immediately halts braking and applies matched pace / gentle catch-up acceleration so the rider never gets detached off the back; once behind the rear wheel (`rider.distance <= targetRider.distance - BIKE_LENGTH`) with matched speed and safe merge clearance, transitions to `'following'` and tucks directly onto the target wheel.
- **3D Spatial Paceline Discipline**:
  - In `paceline` archetype (and 2–12 rider working groups): enforces strict single-file Column A behind the puller when `|crosswindSkew|` is below threshold, and gentle leeward stagger `gap * crosswindSkew` when crosswind is active.
  - Prevents the rider directly ahead from triggering peer `overlapPenalty` or Pass 3 sideways shoves against a drafting follower behind them, and guarantees followers abreast of the puller (`dLong < 1.0 m`) still detect the puller and slide smoothly behind once longitudinal ease-back opens half a bike length.
  - Widens rotating-off lateral offset to `~2.0–2.35 m` on open tarmac (clamped safely on narrow cobbles / two-way roads), holding that wide channel until physically clearing the target working rider's rear wheel before gliding back into single-file draft.
- **HUD Telemetry & Queue Strip**:
  - Updates the Target Wattage Meter and compact rotation pill to reflect live target wheel name, remaining meters, `0–100%` distance progress, and stage indicator (`Swinging Wide`, `Feathering Brakes`, `Matching Pace`, `Tucking In`) with zero references to a 5-second countdown.

### Verification Strategy

- Automated unit & multi-second simulation tests covering:
  1. **2-rider breakaway wheel lock (screenshot scenario)**: Red follower starting abreast/offset from Blue puller eases back and locks strictly single-file directly onto Blue's wheel with high 3D draft and zero side-by-side lingering.
  2. **Crosswind vs. calm alignment**: Strictly single-file (`~0 m` lateral offset) in calm air; subtle diagonal echelon stagger only when crosswind is present.
  3. **Wide wind-aware peel-off & no 5s cutoff**: Rotating-off rider swings `>= 1.85 m` wide to the side away from wind / opposite the working line, stays rotating past 5 seconds in a longer group until clearing the last working rider (ahead of sit-in slackers), feathers brakes smoothly on flats/descents, matches speed at the rear wheel without getting dropped, and tucks directly into draft.
  4. **Player Manual/Trainer & Auto Rotate-Off parity**: Verifies automatic wide swing, brake feathering, anti-drop match, `[O]` early cancel, and updated HUD state with no 5-second timer dependency.
