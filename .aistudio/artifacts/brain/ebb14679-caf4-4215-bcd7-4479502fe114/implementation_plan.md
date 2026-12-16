# Still-Air Paceline Coordinator & Explicit Group-Work Refactor

A root-cause diagnosis of why riders currently break formation, jump into the wind, and chase swinging-off leaders—followed by a unified still-air **Paceline Coordinator** architecture with an explicit 7-state rider machine, `SINGLE_PACELINE` and `THROUGH_AND_OFF` rotation modes, forgiving human-player integration, dynamic Group Harmony coupling, and a toggleable visual debug overlay.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> Please review the root-cause findings and architecture below before we begin editing code. Unless you specify otherwise, we will proceed with these recommended defaults:

- **Still-Air Canonical Lanes (Recommended)**: Remove crosswind/echelon lateral skew from paceline alignment and drafting so every active group runs on two straight, parallel road-relative lanes (`workingLane` and `dropBackLane`). Road-edge clamping and smooth corner curves remain intact, while echelon stagger is disabled.
- **Large Peloton Front vs. Pack Body (Recommended)**: Apply the Paceline Coordinator to every active group with 2+ riders (breakaways, chase groups, group rides, and the front working train of larger pelotons). In large pelotons, riders outside the active front working rotation sit cleanly behind `workingQueue` as `SITTING_IN` (or pack-body drafters aligned behind the working column) without breaking out into the wind.
- **Preserved Group Harmony UI & Mechanics (Recommended)**: Keep the existing 0–100 Group Harmony meter, breakaway cooperation banner/stance toggle, and harmony collapse alerts fully intact, while wiring Harmony directly into rotation mode (`THROUGH_AND_OFF` vs. `SINGLE_PACELINE`), pull durations, pull-through hesitation, and worker frustration (`SITTING_IN` / `ATTACKING`).
- **Debug Overlay Toggle (Recommended)**: Expose a compact toggle button in the race HUD controls (plus a keyboard shortcut, `[B]`) that renders the live `workingLane` and `dropBackLane` guides on the road alongside a crisp mode banner (`SINGLE` / `THROUGH-AND-OFF`), per-rider state badges, and queue indices—off by default during normal racing.

---

## Root-Cause Diagnosis: Why Riders Currently Break Formation

Inspecting the current drafting, paceline turn manager, 3D pack positioning solver, AI tactics, and simulation loop revealed five structural defects causing the exact behaviors you observed:

1. **Split-Brain Steering & Queue Ownership**: The tactical paceline loop maintains a single flat queue and 4 coarse phases (`pulling`, `rotating-off`, `following`, `solo`), while the 3D spatial positioning engine independently re-groups riders, assigns its own two-column layout, runs a 9-candidate wake-gradient search, infers an `implicitRotateOff` heuristic, and executes its own overtaking pass solver. Because neither system owns a canonical `workingQueue` or explicit per-rider state machine, they continuously pull riders in conflicting directions.
2. **Aggressive Overtaking & Wind-Jumping While Drafting**: The 3D overtaking solver ("Force C") and soft wheel-lock breakout logic trigger lateral step-outs (~1.1 m into open air) whenever a drafting rider experiences brief acceleration or speed ripples above the wheel ahead, or whenever a queued follower carries `targetRole: 'pull'`. Combined with a 9-candidate lateral wake scan running every 4 frames, riders repeatedly pop out of the draft into the wind on tiny power fluctuations.
3. **Unstable Queue Order & Crosswind/Apex Lane Drift**: The paceline queue is rebuilt every tick from instantaneous physical distance rather than maintained as an explicit ordered `workingQueue` + `sitInQueue`. Minor spacing ripples shuffle who is "ahead," while crosswind echelon skew, racing-line apex drift, personal lateral bias, and sinusoidal weave pull followers off a straight working line.
4. **Following Leaders Who Swing Off**: When a pull ends, the rotating-off rider remains inside the single flat queue and the 3D solver's staggered 4-frame wake search + `leadAnticipation` (projecting `leadSt.laneVelMps` forward) causes the immediate follower to steer *with* the outgoing leader's initial sideways movement before dropping the stale draft lock.
5. **Fragmented Human Player & Harmony Coupling**: Player front-pull detection, wide rotate-off, and sit-in handling are patched across multiple modules without forgiving longitudinal queue hysteresis or clean automatic promotion when the player eases or drifts off the working line. Meanwhile, Group Harmony affects AI attack probability but does not drive `THROUGH_AND_OFF` vs. `SINGLE_PACELINE` mode selection, pull-through hesitation, or `SITTING_IN` merge-gap etiquette.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces ad-hoc draft-seeking, crosswind echelons, and opportunistic intra-group overtaking with a single authoritative **Still-Air Paceline Coordinator** that owns queue membership, lane assignments, speed targets, rotation mode, and explicit rider states for every multi-rider group.
- **Target Experience**: Watching or riding inside a breakaway, chase group, or peloton front train looks and feels like real still-air road cycling—a rock-steady straight working line, zero random wind-jumping, crisp peel-offs into a parallel recovery lane, riders slotting smoothly ahead of sit-in freeloaders, and seamless conveyor-belt `THROUGH_AND_OFF` rotations when harmony and race urgency peak.
- **Key Value**: Eliminates lateral chaos, prevents AI pileups or braking behind the human player, and turns Group Harmony into a visibly tangible tactical engine on the road.

### Explicit 7-State Rider Machine

```
                      ┌─────────────────────────────────────────┐
                      ▼                                         │
               ┌─────────────┐    pull complete / cleared       │
               │   PULLING   │──────────────────────────────┐   │
               │ (workQ[0])  │                              ▼   │
               └─────────────┘                       ┌──────────────┐
                      ▲                              │ SWINGING_OFF │
                      │ promoted when                │ (pop workQ[0]│
                      │ workQ[0] leaves              │  same frame) │
                      │                              └──────┬───────┘
               ┌──────┴──────┐                              │ reached
               │  DRAFTING   │                              │ dropBackLane
               │(workQ[1..n])│◄─────┐                       ▼
               └──────┬──────┘      │                ┌──────────────┐
                      │       ┌─────┴─────┐          │DRIFTING_BACK │
         declines /   │       │ REJOINING │◄─────────│ (drop lane,  │
         frustrated   │       │(match spd,│ cleared  │  coast spd)  │
                      ▼       │ tuck ahead│ workQ    └──────────────┘
               ┌─────────────┐│ of sitIn) │
               │ SITTING_IN  │└───────────┘
               │ (sitInQueue │    (leaves ~1.5 bike-length merge gap
               │  behind wQ) │     whenever any worker is REJOINING)
               └──────┬──────┘
                      │ intentional surge / harmony attack
                      ▼
               ┌─────────────┐
               │  ATTACKING  │  (fully detached from coordinator,
               └─────────────┘   steers to clear road space)
```

---

## 2. User Experience, Motion & Debug View

- **Single Paceline Feel (`SINGLE_PACELINE`)**:
  - Active during steady tempo, lower harmony, or when fewer than 4 riders are in `workingQueue`.
  - `workingQueue[0]` pulls straight along `workingLane` for 10–25 s (shortening when harmony dips or short-term W' exertion spikes).
  - On the exact frame `PULLING` ends, the rider leaves index 0 and enters `SWINGING_OFF`, smoothly gliding ~1.5 rider widths (~1.15–1.20 m) laterally to `dropBackLane` and easing to 88–92% of `groupTargetSpeed`.
  - The newly promoted `PULLING` rider drives straight ahead in `workingLane` with zero lateral twitch toward the outgoing rider.
  - Once the dropping rider's rear wheel clears `workingQueue[last]`, they enter `REJOINING`, match `groupTargetSpeed`, and glide cleanly back into `workingLane` ahead of `sitInQueue` (whose front rider opens a ~1.5 bike-length gap automatically).
- **Through-and-Off Feel (`THROUGH_AND_OFF`)**:
  - Automatically activates when Group Harmony is high (e.g., ≥ 72%), race urgency is elevated (active chase, defending a breakaway gap, or late-race tempo), and `workingQueue.length >= 4`.
  - `dropBackLane` tightens to ~1.2 rider widths (~0.92–0.96 m) beside `workingLane`.
  - As soon as the new `PULLING` rider's front wheel clears the old leader by ~0.5 bike length (~0.9 m, roughly 2–4 s), they immediately swing into `dropBackLane` and ease gently to 95–97% of `groupTargetSpeed`, producing a fluid, continuous two-column conveyor belt.
- **Human Player Flow**:
  - Riding inside a working rider's draft tail keeps you comfortably tracked in `workingQueue` with forgiving longitudinal tolerance (~±1.4 m / brief power dips won't eject you or cause AI behind to swerve).
  - Moving to the front and holding/exceeding `groupTargetSpeed` promotes you to `PULLING` and boosts Group Harmony.
  - Easing off at the front or drifting laterally out of `workingLane` cleanly promotes the next AI worker into `PULLING` so AI riders roll smoothly past instead of stacking on your wheel.
  - Staying at the rear and declining turns as the line rotates past classifies you as `SITTING_IN`, feeding straight into the existing Group Harmony drain and breakaway cooperation feedback.
- **Toggleable Paceline Debug Overlay**:
  - Off by default; toggled via a compact HUD debug button or keyboard shortcut (`[B]`).
  - Projects straight 3D road-ribbon lines for `workingLane` (emerald/cyan) and `dropBackLane` (amber) ahead and behind the focused group, displays a floating mode badge (`SINGLE` vs. `THROUGH-AND-OFF` + `groupTargetSpeed` + Harmony %), and tags visible group riders with their exact state (`PULL`, `SWING`, `DRIFT`, `REJOIN`, `DRAFT`, `SIT`, `ATK`) and queue index (`W0`, `W1`, `S0`, etc.).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Single Authoritative Coordinator Driving Both Physics & 3D Lanes**
  - *Chosen Approach*: Create a dedicated still-air `PacelineCoordinator` module that maintains per-group `workingQueue`, `sitInQueue`, `rotationMode`, `groupTargetSpeed`, lane coordinates, and each rider's explicit 7-state machine. Both longitudinal pacing/power and 3D lateral positioning read directly from this coordinator rather than re-deriving columns or wake gradients.
  - *Why*: Eliminates the split-brain conflict between 2D tactical lanes and 3D Force B/Force C solvers—the root cause of erratic weaving and leader-chasing.
  - *Alternatives Considered*: Patching more exclusions onto Force B/Force C in the 3D solver; rejected because heuristic overrides remain fragile under power ripples and player input.
- **Decision 2 — Hard Lock Against Overtaking While `DRAFTING`**
  - *Chosen Approach*: Disable lateral overtaking entirely while a rider is in `DRAFTING`. When raw speed slightly exceeds `workingQueue[myIndex - 1]`, apply smooth soft-pedaling / speed damping to hold a steady wheel gap. Only break out of `DRAFTING` on an explicit state transition (`PULLING`, `SITTING_IN`, `ATTACKING`) or if the direct wheel ahead cracks and loses pace for 2.5 consecutive seconds.
  - *Why*: Completely eradicates random wind-jumping while still preventing a rider from getting trapped indefinitely behind a genuinely bonked/cracking teammate.
- **Decision 3 — Same-Frame Atomic Queue Pop on `SWINGING_OFF`**
  - *Chosen Approach*: On the exact tick a `PULLING` rider transitions to `SWINGING_OFF`, immediately pop them from `workingQueue[0]`, promote the next worker to `workingQueue[0]` (`PULLING`), and assign every `DRAFTING` rider's target strictly to `workingQueue[myIndex - 1]` + `workingLane` (never the lateral position of any `SWINGING_OFF` or `DRIFTING_BACK` rider).
  - *Why*: Guarantees zero-frame follower chase of an outgoing leader.
- **Decision 4 — Critically Damped Lateral Steering**
  - *Chosen Approach*: Drive lateral transitions between `workingLane` and `dropBackLane` through a smooth critically damped / velocity-capped lane interpolator (~1.3–1.8 m/s max lateral velocity, gentle acceleration ramp) so lane changes glide naturally without snapping.
  - *Why*: Matches realistic bike-handling kinematics and keeps chase/onboard cameras rock-steady.
- **Decision 5 — Dynamic Group Harmony Feedback Loop**
  - *Chosen Approach*: Preserve the existing 0–100 `group.harmony` metric and HUD indicators, and tie it bidirectionally to coordinator parameters:
    - High harmony (≥ 72%): full crisp pulls, zero pull-through hesitation, and automatic `THROUGH_AND_OFF` promotion when urgency is high and `workingQueue.length >= 4`.
    - Falling harmony (< 65%): automatic fallback from `THROUGH_AND_OFF` to `SINGLE_PACELINE`, shortened pulls (scaled down smoothly with harmony), brief pull-through hesitation (0.6–1.8 s gap-closing delay when a leader swings off, creating organic tempo dips), and elevated probability for frustrated AI workers to drop to `SITTING_IN` or launch an `ATTACKING` move.

---

## 4. Technical Architecture & Data Strategy

### System Architecture & Data Flow

```
┌────────────────────────────────────────────────────────────────────────────┐
│                        Simulation Tick (fixed dt)                          │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  1. Group Partition & Still-Air Draft                                      │
│     • Partition riders into active groups (2+ riders)                      │
│     • Still-air 3D slipstream (zero crosswind skew / zero echelon offset)  │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│  2. Still-Air Paceline Coordinator (Authoritative State & Queue Owner)     │
│     Per active group:                                                      │
│     • workingQueue[] + sitInQueue[] + droppingIds[]                        │
│     • mode: SINGLE_PACELINE | THROUGH_AND_OFF                              │
│     • lanes: workingLaneM (0.0m) | dropBackLaneM (+1.18m / +0.94m)         │
│     • groupTargetSpeedMps (from leader effort + Group Harmony)             │
│     • Explicit 7-state transitions (atomic pop on SWINGING_OFF)            │
│     • Human Player classification (forgiving tail lock, front promote,     │
│       ease/drift handoff, sit-in detection)                                │
│     • Group Harmony update <-> hesitation, pull length, mode, AI mood      │
└──────────────────┬──────────────────────────────────────┬──────────────────┘
                   │                                      │
                   ▼                                      ▼
┌──────────────────────────────────────┐  ┌──────────────────────────────────┐
│  3. Longitudinal Power & Physics     │  │  4. Smooth Lateral 3D Steering   │
│     • PULLING: set groupTargetSpeed  │  │     • Coordinator-locked lanes   │
│     • DRAFTING: match workQ[i-1]     │  │       (no Force-C wind-jumping   │
│       speed via soft-pedal damping   │  │       or wake-wandering while    │
│       (no overtaking unless cracked  │  │       DRAFTING / SITTING_IN)     │
│       for 2.5s+)                     │  │     • Critically damped glide    │
│     • SWING/DRIFT: 88-92% (Single)   │  │       between workingLane &      │
│       or 95-97% (Through-and-Off)    │  │       dropBackLane               │
│     • REJOINING: accelerate smoothly │  │     • Safe wheel/body clearance  │
│       to groupTargetSpeed            │  │       + road-edge clamping       │
│     • SITTING_IN: hold workingQueue  │  └─────────────────┬────────────────┘
│       tail + 1.5 bike merge gap      │                    │
│       during REJOINING               │                    ▼
└──────────────────────────────────────┘  ┌──────────────────────────────────┐
                                          │  5. Toggleable Debug Overlay     │
                                          │     • Road lane ribbons (work /  │
                                          │       drop-back) in 3D canvas    │
                                          │     • Mode badge + Harmony +     │
                                          │       per-rider State & Queue #  │
                                          └──────────────────────────────────┘
```

### Data Model & Key Coordinator Contracts

- **Group Coordinator State** (attached to each `PelotonGroup`):
  - `mode`: `'SINGLE_PACELINE' | 'THROUGH_AND_OFF'`
  - `workingQueue: string[]` (ordered front-to-back active workers; index `0` is the sole `PULLING` rider)
  - `sitInQueue: string[]` (ordered riders sitting behind the working line)
  - `droppingRiders: string[]` (riders currently in `SWINGING_OFF`, `DRIFTING_BACK`, or `REJOINING`—explicitly excluded from `workingQueue` so followers never target them)
  - `workingLaneM` & `dropBackLaneM` (straight parallel still-air offsets in meters relative to road centerline; open-side direction latched per group so lanes never flip-flop mid-rotation)
  - `groupTargetSpeedMps`, `pullElapsedSec`, `pullDurationSec`, `pullThroughHesitationSec`, `prevLeaderId` (used for the ~0.5 bike-length wheel-clear trigger in `THROUGH_AND_OFF`)
- **Per-Rider Paceline Fields** (extended cleanly alongside legacy `pacelinePhase` compatibility for HUD/badges):
  - `pacelineState`: `'PULLING' | 'SWINGING_OFF' | 'DRIFTING_BACK' | 'REJOINING' | 'DRAFTING' | 'SITTING_IN' | 'ATTACKING' | 'SOLO'`
  - `pacelineQueueType`: `'working' | 'sit-in' | 'dropping' | null` & `pacelineQueueIndex: number`
  - `pacelineFollowRiderId: string | null` (explicitly `workingQueue[myIndex - 1]`, never a swinging-off rider)
  - `aheadCrackedTimerSec: number` (counts consecutive seconds the direct wheel ahead is genuinely losing pace; only triggers relief pass after 2.5 s)
  - `playerFrontEaseTimerSec: number` (forgiving tolerance before promoting the next AI rider when the player eases or drifts off `workingLane`)
- **Backward Compatibility Mapping**:
  - Map the 7 explicit states cleanly to existing UI/telemetry flags (`PULLING` → `'pulling'`, `SWINGING_OFF | DRIFTING_BACK | REJOINING` → `'rotating-off'`, `DRAFTING | SITTING_IN` → `'following'`) so existing HUD pills, target watt meters, breakaway cooperation banners, and commentary continue working seamlessly.

### Verification & Testing Strategy

- **Deterministic Unit Tests (`node:test`)**:
  - Verify `SINGLE_PACELINE` full rotation lifecycle (`PULLING → SWINGING_OFF → DRIFTING_BACK → REJOINING → DRAFTING`), atomic index-0 pop on the exact `SWINGING_OFF` frame, zero lateral follower drift toward the swinging-off leader, and `SITTING_IN` opening a ~1.5 bike-length gap ahead of freeloaders.
  - Verify `THROUGH_AND_OFF` activation (high harmony + urgency + 4+ workers), tighter ~1.2 rider-width lane spacing, ~0.5 bike-length front-wheel clearance trigger (~2–4 s), 95–97% drop-back speed, and automatic fallback to `SINGLE_PACELINE` when harmony drops.
  - Verify zero random wind-jumping while `DRAFTING` under speed/wattage ripples, plus controlled pass relief only after 2.5+ s behind a genuinely cracked rider.
  - Verify Human Player scenarios: forgiving draft-tail tracking, front pull promotion (+harmony), smooth AI promotion when player eases or drifts laterally, and `SITTING_IN` classification when declining turns.
  - Verify existing paceline, drafting, 3D pack positioning, and player pull-rotation regression suites remain green.
- **Live Browser Visual Verification**:
  - Launch the running app in headless Chromium with the new Paceline Debug Overlay toggled on to visually confirm straight still-air lanes, clean `SINGLE` and `THROUGH-AND-OFF` rotations, smooth lateral gliding, and accurate state/queue badges.
