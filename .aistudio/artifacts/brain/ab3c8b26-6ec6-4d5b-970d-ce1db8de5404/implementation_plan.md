# VeloPixel Sim — Tactical AI Realism, Grand Tour Sprinters & Smooth 4x/8x Simulation

This update refines peloton race dynamics across intermediate Sprint/KOM banners, Grand Tour squad selection, progressive race-long attacking modulated by group harmony breakdown, and same-group attack reactions, while eliminating framerate choppiness at 4x and 8x simulation speeds.

### User Review & Critical Decisions

> [!IMPORTANT]
> All tactical design requirements and latest revisions have been incorporated into this plan alongside the 4x/8x framerate optimization:

- **Confirmed (Latest Feedback) — Group Harmony Governs Attack Likelihood**: Riders in a **harmonious group remain much less likely to attack**; smooth, cooperative pacelines preserve energy and keep the group working together. When **group harmony breaks down** (riders skipping pulls, pacing disputes, or harmony collapsing), the **progressive race-distance attack likelihood curve fully activates**, triggering frustrated or opportunistic attacks.
- **Confirmed — Contesting Remaining Sprint/KOM Points**: When a breakaway ahead does not claim all available points places at an intermediate Sprint or KOM banner, **only riders assigned Sprint or KOM jobs** in trailing groups will contest the remaining places.
- **Confirmed — Grand Tour Sprinter Selection Scope**: Bringing a team's highest-rated sprinter (even if ranked outside the team's top 5 overall) applies to **both AI Grand Tour squads and the default user squad**.
- **Confirmed — Progressive Attack Curve & Early Breakaway Window**: Team and Stage races **keep the first 25% restricted to Breakaway-assigned riders** (starting at a very low rate in the first 10%), and **ramp attack likelihood progressively for all eligible attackers after 25%** up to very high intensity in the final 10%, subject to group harmony breakdown.
- **Confirmed — Same-Group Attack Spotting**: When a rider attacks inside a group, **anyone positioned behind the attacker in that same group** can spot and evaluate following the move once per attack if normal tactical, role, and energy conditions are met.
- **Included Performance Fix — Smooth 4x & 8x Simulation Framerate**: High-speed simulation modes will cache pre-scaled parallax background art offscreen, precompute shared peloton lookups per tick, decouple heavy tactical brain evaluations from sub-frame physics steps, and pace substeps uniformly so 4x and 8x play out smoothly at 60 FPS.

---

### 1. Overview & Core Concept

- **What It Does**: Upgrades VeloPixel Sim's autonomous race craft and simulation fluidity so multi-group races behave like real WorldTour stages from kilometer zero to the finish line, even when fast-forwarded at 4x or 8x in Simulation Mode.
- **Target Audience / Persona**: Tactical cycling fans and directors testing team orders, stage assignments, breakaway survival, points jersey battles, and Grand Tour squad composition.
- **Key Value**:
  - Groups working in harmony stay cohesive and do not relentlessly attack themselves; attacks emerge naturally when cooperative rotation frays or collapses.
  - Points and Mountains jersey contenders no longer give up free points when a small 1–3 rider breakaway crosses a banner ahead of the peloton.
  - Every Grand Tour team lines up with a genuine fast finisher when one exists on its roster, making bunch sprints and green-jersey battles deeper and more authentic.
  - Attacks unfold organically across the whole race distance rather than switching on abruptly at the halfway mark, and riders behind an attacker naturally react when a move goes up the road in front of them.
  - Watching races unfold at 4x and 8x runs at a steady, stutter-free framerate.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Grand Tour & Team Race Setup**: Opening a Stage Race or Team Race populates the user's default 5-rider squad and AI Grand Tour rival squads with each team's top riders plus its highest-rated sprinter (replacing the 5th overall slot if no sprinter was already in the top 5), automatically assigning appropriate sprint co-leader or sprint support roles when leader slots permit.
  2. **Harmonious Grouping vs. Harmony Breakdown Attacks**: While a group rotates smoothly (high harmony), riders settle into drafting and paceline work without chaotic infighting. As harmony degrades (riders refusing to pull, mismatch in speeds, or harmony dropping toward 0%), the progressive attack likelihood curve takes full effect, prompting sharp counter-attacks and flyers while riders behind the attacker visibly react and jump across.
  3. **Early Breakaway & Progressive Attacks (0% → 100%)**: During the first 10% of a stage, attacks are rare; through 25%, only designated breakaway riders probe the front in team races. Past 25%, attack likelihood scales steadily with stage distance—building through mid-race climbs and peaking in the final 10%—unleashing explosive moves whenever group cooperation fractures.
  4. **Intermediate Sprint & KOM Banners Behind a Breakaway**: As trailing groups approach within the final 700–950 meters of a Sprint (top 5 score) or KOM banner (top 2 to top 8 score depending on category), riders with Sprint or KOM assignments check how many riders have already crossed the line. If points places remain open, they break out of passive group-chase locks and launch a crisp sprint/climb effort for the remaining points; if all places were already swept up ahead, they conserve energy.
  5. **1x / 2x / 4x / 8x Simulation Playback**: Clicking `4x` or `8x` in the Simulation Mode speed selector advances the peloton smoothly across custom multi-layer pixel parallax scenery and undulating gradients without frame drops or rubber-band camera lurches.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Crisp 16-bit broadcast cycling arcade presentation paired with a clean dark-stone tactical telemetry HUD.
  - *Color Palette & Mood*: Preserves the existing 60-30-10 visual balance—natural regional sky/terrain canvas (`60%`), dark stone HUD framing (`stone-950` / `stone-800`, `30%`), and high-contrast semantic accents (`amber-400` active speed & telemetry highlights, `emerald-400` Sprint cues, `rose-400` KOM cues, `10%`).
  - *Typography & Hierarchy*: Crisp pixel headers for arcade badges paired with strict monospace tabular numerals (`tabular-nums`) across all speed, wattage, gap, and distance readouts so numbers never jitter horizontally during 4x/8x playback.
  - *Component Styling & Layout*: Maintains the split-screen race viewport (top undulating road canvas with unobtrusive 3-zone top telemetry bar; bottom interactive elevation profile; right-hand team control sidebar) with single-line controls (`whitespace-nowrap`) and zero diagnostic clutter.
- **Interactive Feedback & Motion**:
  - Immediate (`< 100ms`) speed-button state switching in the Simulation HUD.
  - Smooth 60 FPS horizontal camera tracking and parallax scrolling at all simulation multipliers, avoiding erratic substep drops that previously caused uneven per-frame displacement.
  - Clear in-world rider speech callouts and race radio commentary when harmony drops, when attacks launch, or when riders contest remaining points behind the breakaway.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Group Harmony Suppression & Breakdown Attack Activation**
  - *Chosen Approach*: Gate autonomous attack probability through a continuous harmony modifier:
    - When a group is highly harmonious (`harmony >= 75%`), attack probability is suppressed by `80%–90%` (`0.10x–0.20x` multiplier), keeping the working group unified.
    - In moderate harmony (`40%–74%`), the suppression softens gradually (`0.25x → 0.70x`).
    - When group harmony breaks down (`harmony < 40%`, down to 0% collapse), the suppression completely vanishes and the full progressive attack curve takes effect (`1.0x → 1.5x`), matching the real-world cycling dynamic where riders attack out of frustration when the paceline stops rolling.
    - Exceptions: Final summit ascents, the final 10% of a race, or explicit tactical stage-job orders (e.g. designated leader summit attacks) retain high attacking intent regardless of group harmony.
  - *Why*: Prevents well-working pacelines from repeatedly disintegrating for no reason while ensuring races get dynamic and fractured when cooperation fails.
  - *Alternatives Considered*: A binary on/off switch at 50% harmony was passed over in favor of a smooth dampening curve that scales seamlessly with paceline cohesion.

- **Decision 2: Banner Points Awareness & Chase Preemption for Sprint/KOM Job Riders**
  - *Chosen Approach*: Compute unclaimed points places dynamically at each banner (`5` places for Intermediate Sprints; `8 / 6 / 4 / 3 / 2` places for `HC / Cat 1 / Cat 2 / Cat 3 / Cat 4` KOMs). When `ridersAlreadyCrossed < totalPointsPlaces`, riders in trailing groups with Sprint jobs (`earn-sprint-points`, `protect-sprint`, or sprint leader target when unassigned) or KOM jobs (`earn-kom-points`, `protect-kom`, or KOM leader target when unassigned) preempt any active long-range group `chase` lock inside the banner approach window (`~720m` for sprints, `~950m` for climbs) and contest the line—including during the first 25% of a race. When `ridersAlreadyCrossed >= totalPointsPlaces`, they skip the banner kick completely to save `W'`.
  - *Why*: Previously, trailing Sprint/KOM riders got trapped in an early-return 10-second `chase` state trying to bridge to a distant breakaway—burning their anaerobic reserve before the line and skipping the banner sprint handler altogether.
  - *Alternatives Considered*: Letting all phenotypes in the peloton sprint for minor leftover points was rejected per user confirmation, as GC leaders and domestiques shouldn't waste matches for 4th-place intermediate points.

- **Decision 3: Grand Tour Highest-Rated Sprinter Inclusion**
  - *Chosen Approach*: Introduce a shared 5-rider Grand Tour squad builder used by both AI `grand-tour-top5` opponent teams and the default user squad generator. After ranking a team's roster by overall rating, if none of the top 5 riders carries a Sprinter phenotype, the highest-rated Sprinter on that team's full roster replaces the 5th slot (preserving the user's chosen rider in slot 0 for the default user squad). Squad role assignment also recognizes a brought sprinter as an eligible `sprint` co-leader when a secondary/third leader slot is open, rather than forcing them into a pure domestique role due to lower climbing/5-minute compound rating.
  - *Why*: Pure sprinters naturally score lower on uphill/5-minute compound ratings than GC climbers and rouleurs, causing top sprinters ranked 6th–12th on deep WorldTour squads to be left out of Grand Tours.
  - *Alternatives Considered*: Inflating sprinter global ratings across the whole game was passed over because it would distort non-sprint selection logic and rival rating matching.

- **Decision 4: Same-Group Behind-Attacker Following & Progressive Attack Curve**
  - *Chosen Approach*:
    1. Replace the hard `raceProgress < 0.50` midpoint attack wall with a continuous progress multiplier curve: very low in `0%–10%` (`~0.10x–0.18x` after initial rollout), low-to-moderate in `10%–25%` (`~0.18x–0.35x`, strictly gated to `breakaway` job riders in Team/Stage races `> 10km`), ramping steadily from `25%–90%` (`~0.35x → 1.75x`), and surging to very high (`~2.0x–2.6x`) in the final `10%`.
    2. Expand same-group attack reaction detection so any rider in the same group positioned behind an active primary attacker (`candidate.groupPosition > attacker.groupPosition` and `attacker.distance > candidate.distance`) spots the move immediately—not only riders physically overtaken from behind—and evaluates following/chasing once per attack cooldown window while respecting existing jumper/chaser caps and first-25% breakaway rules.
  - *Why*: Attacks from position 1–3 previously went unseen by positions 4–30 because the attacker never "passed" them from behind, and the 50% wall made the first half of every race artificially quiet.
  - *Alternatives Considered*: Allowing unlimited riders behind an attacker to jump simultaneously was rejected in favor of preserving per-attack jumper/chaser caps and once-per-attack per-rider cooldowns so realistic 2–5 rider moves form without reviving peloton-wide chain reactions.

- **Decision 5: Eliminating 4x / 8x Choppy Framerate**
  - *Chosen Approach*: Four coordinated optimizations:
    1. **Offscreen Pre-Scaled Parallax Canvas Cache**: Pre-scale high-resolution custom `far` and `mid` background art once into offscreen canvases sized to the target viewport height, replacing expensive multi-megapixel bilinear downsampling every frame with fast 1:1 blits.
    2. **Shared Per-Tick Tactical Context**: Precompute field-wide invariants (`top-10 rated rider set`, `stage profile`, `per-banner crossed rider counts`, and `peloton group lookup`) once per simulation tick instead of recalculating them inside each rider's decision call.
    3. **Decoupled AI Tactical Cadence at High Speed**: Integrate rider physics, drafting, paceline spacing, and finish/banner crossings every fixed physics substep (`~30 Hz` race time), while running full AI tactical role evaluations on a lightweight race-time cadence (`~0.10s` race-time interval, with immediate wake-ups on attack passes or banner proximity).
    4. **Uniform Substep Pacing & Throttled React Commits**: Remove erratic mid-frame budget truncation once substep CPU time is sub-millisecond, and pace React HUD/sidebar state snapshots cleanly (`~6 Hz` at 4x/8x) while the HTML5 Canvas renders directly from live simulation refs at 60 FPS.
  - *Why*: Profiling the game loop showed two compounding bottlenecks at 4x/8x: high-res custom PNG downscaling on every render frame plus up to 640 full AI scans per frame hitting the 14ms wall-budget cutoff unevenly (causing 1 substep on one frame and 5 on the next, visible as choppy rubber-banding).

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                        Stage & Grand Tour Squad Builder                      │
│  • Ranks team roster by compound rating                                      │
│  • Injects highest-rated Sprinter into 5-rider squad if none in Top 5        │
│    (applies to AI Grand Tour squads & Default User Squad, keeping Player #1) │
│  • Assigns Sprint Co-Leader target when leader slots & specialty allow       │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │ initializes peloton
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Fixed-Step Race Loop (1x / 2x / 4x / 8x)                 │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ 1. Shared Tick Snapshot (Computed Once per Tick)                       │  │
│  │    • Peloton Groups & Positions  • Top-10 Field Set                    │  │
│  │    • Group Harmony Levels        • Per-Banner Crossed Rider Counts     │  │
│  └───────────────────────────────────┬────────────────────────────────────┘  │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ 2. Same-Group Attack Sighting & Pass Evaluator                         │  │
│  │    • Triggers when attacker passes candidate OR launches ahead in      │  │
│  │      same group (candidate behind attacker, 1 evaluation per cooldown) │  │
│  │    • Enforces jumper/chaser caps & First-25% Breakaway-only rule       │  │
│  └───────────────────────────────────┬────────────────────────────────────┘  │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ 3. Tactical AI Decision Engine (Cadence-Gated + Event Wake-Up)         │  │
│  │    • Harmony Factor: High harmony suppresses attacks (~0.15x);          │  │
│  │      broken harmony unlocks full progressive attack curve (1.0x-1.5x)  │  │
│  │    • Progressive Curve: Very low (0-10%) → Breakaway-only (0-25%)      │  │
│  │      → Smooth ramp (25-90%) → Very high (90-100%)                      │  │
│  │    • Banner Points Contest: Preempts distant chase lock within         │  │
│  │      720m-950m for Sprint/KOM job riders when points places remain     │  │
│  └───────────────────────────────────┬────────────────────────────────────┘  │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │ 4. Physics, Drafting & Paceline Integration (Every Substep)            │  │
│  └───────────────┬────────────────────────────────────────┬───────────────┘  │
└──────────────────┼────────────────────────────────────────┼──────────────────┘
                   │ 60 FPS direct ref read                 │ ~6–10 Hz snapshot
                   ▼                                        ▼
┌──────────────────────────────────────┐  ┌────────────────────────────────────┐
│     2D Pixel Race Canvas Renderer    │  │   React HUD, Elevation & Sidebar   │
│  • Offscreen Pre-Scaled Parallax     │  │  • Speed Controls (1x/2x/4x/8x)    │
│    Layer Cache (1:1 fast frame blit) │  │  • Tabular-Nums Telemetry & Gaps   │
│  • Undulating Road & Rider Sprites   │  │  • Team Orders & Standings         │
└──────────────────────────────────────┘  └────────────────────────────────────┘
```

- **Data Model & State**:
  - **Group Harmony Attack Modulator**: Computes `effectiveAttackProb = baseProgressCurve(progress) * harmonyFactor(groupHarmony)`:
    - `harmonyFactor` scales smoothly from `0.15` at `harmony = 100` up to `1.0` at `harmony = 40`, and up to `1.4` at `harmony <= 10` (collapse/protest).
    - Hard overrides remain for summit finishes and the final 10% of a stage so race finales remain decisive.
  - **Banner Points Places Counter**: Maps each route banner (`sprint` = 5 places; `kom` = `8 / 6 / 4 / 3 / 2` places for `hc / cat1 / cat2 / cat3 / cat4`) to the live count of riders whose `distance >= bannerDistanceMeters`, determining `remainingPointsPlaces > 0`.
  - **Progressive Attack Multiplier**: Pure function returning a continuous scalar from `~0.10` in the opening 10% through `~0.35` at 25%, `~0.75` at 50%, `~1.45` at 80%, and `~2.30` in the final 10%, consumed across spontaneous attack triggers while preserving the `0%–25%` `breakaway`-only filter in Team/Stage races.
  - **Same-Group Attack Reaction Cooldowns**: Existing per-rider `passedAttackCooldowns[attackerId]` map records that a rider behind an attacker in the same group has already evaluated reacting to that specific attack surge, preventing repeated probability rolls on subsequent ticks.
  - **Offscreen Parallax Tile Cache**: In-memory lookup keyed by image source and scaled pixel dimensions `(drawWidth, drawHeight)` storing pre-rendered offscreen `<canvas>` tiles for instant horizontal tiling.

- **Interactive Component & State Mapping**:
  - **Stage Race & Team Race Initialization**: Selecting a rider or launching with defaults runs the Sprinter-aware 5-rider selector; manual edits in the Team Roster picker continue to let the user override any slot freely.
  - **Simulation Speed Selector (`1x` / `2x` / `4x` / `8x`)**: Updating the active speed ref immediately adjusts the simulation substep plan without restarting the animation loop or resetting race state; connecting a Bluetooth Smart Trainer still locks physics to `1x` real time.
  - **Team Control Sidebar & Stage Job Overrides**: Assigning a rider to `Earn Sprint Points`, `Lead-Out / Protect Sprint`, `Earn KOM Points`, `Protect KOM`, or `Breakaway` mid-stage immediately updates their eligibility for contesting remaining banner places or early breakaway moves on the very next tactical evaluation.
