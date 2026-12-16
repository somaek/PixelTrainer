# Peloton Chase AI & Multi-Team Coalition Upgrade Plan

## Summary
Upgrade the peloton pursuit engine so late-race breakaways (especially 20–30 km from the finish) face realistic, organized, multi-team chases instead of riding away uncontested. The new system introduces a three-tier catch-rate state machine (`CONTROLLED`, `URGENT`, `FULL_GAS`), multi-team chase coalitions contributing 1–2 domestiques per squad, sacrificial domestique pulls with zero front-rider bottlenecking, protected leader sheltering, and live race-feed escalation alerts.

> [!IMPORTANT]
> **Confirmed Design Decisions**
> - **Player Squad Domestiques:** Player AI domestiques automatically join the peloton chase coalition during `URGENT` / `FULL_GAS` chases whenever the player's team qualifies, unless overridden by an active player Team Order.
> - **Fixed Distance Thresholds:** Keep the exact **30 km** (`URGENT`) and **15 km** (`FULL_GAS`) remaining distance thresholds across all courses without scaling them down on shorter stages.
> - **Race Mode Scope:** Apply the multi-team coalition and sacrificial domestique chase system strictly to **Team, Stage Race, and Season modes** (leaving Solo Race mode unchanged).

---

## 1. Overview & Core Concept

Currently, late-race attacks 20–30 km from the finish frequently escape because the peloton relies on a loose mid-race time leash, caps controlling squads to a single domestique tractor pulling 2-minute turns, pulls tractors off early for individual W' conservation, and never allows the player's un-ordered domestiques to contribute to a coalition.

This upgrade replaces that passive behavior with a realistic pro-peloton pursuit hierarchy:
1. **Periodic Catch-Rate State Machine:** Evaluates `kmRemaining` and `gapSeconds` every 15–30 seconds of race time (with immediate upward escalation when a threat crosses a threshold) to switch the peloton cleanly between `CONTROLLED`, `URGENT`, and `FULL_GAS`.
2. **Multi-Team Chase Coalition:** Mobilizes every peloton team that has a protected contender relevant to the stage and **no rider in the leading breakaway**, assigning **1–2 non-leader domestiques** per team to rotate at the front.
3. **Sacrificial Domestique Rotations:** Overrides individual W' and glycogen preservation in `URGENT` and `FULL_GAS` states, uses 60–90s recovery rotations in `URGENT`, switches to 108%–115% CP sacrificial pulls down to `< 10%` W' in `FULL_GAS`, and instantly swings fading/exhausted pullers off the nose to prevent bottlenecking.
4. **Protected Leader Discipline & Live Feedback:** Keeps team leaders tucked in the draft until they have no domestiques left inside 8 km to go, and surfaces chase escalations directly in the Race Radio / ticker feed.

---

## 2. User Experience & Gameplay Feel

- **Authentic Breakaway Tension:** Attacking 20–30 km out no longer guarantees a free solo victory. As soon as you open a gap inside 30 km (or push past 5 seconds per km remaining), rival squads organize a visible multi-team train on the nose of the peloton and start chewing back seconds every kilometer.
- **Tactical Team Dynamics:**
  - Teams with a rider already up the road visibly sit on the wheels and refuse to pull—rewarding players who place a teammate in the breakaway to neutralize rival chases.
  - Teams defending a Sprinter, Classics/Puncheur favorite, or GC contender commit 1–2 domestiques each, rotating smoothly across 3+ squads so fresh pullers keep the pace relentless.
  - Your own AI domestiques automatically pitch into the coalition if your team has a protected leader in the pack and no active Team Order overrides them—while issuing any Team Order (`Sit In`, `Pace`, `Lead Out`, `Attack`, etc.) immediately takes back full manual tactical control.
- **High-Drama Panic Chases Inside 15 km:** When `FULL_GAS` triggers, front domestiques visibly bury themselves at 108%–115% CP until `< 10%` W', then swing straight off the front as fresh teammates step through—creating realistic attrition and higher post-stage `stageLoad` for sacrificial workers in Season Mode.
- **Clear Race Feed Callouts:** Escalations emit crisp notifications in the Race Radio ticker (e.g., *"Peloton ramps up the chase — 3 teams on the front"* and *"[Rider] goes full gas on the front to close the gap"*) so the player feels the peloton responding in real time.

---

## 3. Key Product Decisions & Trade-Offs

- **Three-Tier Chase State Cadence & Hysteresis:**
  - *Chosen Approach:* Re-evaluate peloton chase state on a 15–20s race-time cadence (stored per peloton pursuit state) while allowing immediate upward escalation (`CONTROLLED` -> `URGENT` -> `FULL_GAS`) and requiring a brief buffer before stepping down so marginal gaps don't cause state flicker.
  - *Exact Thresholds:*
    - `CONTROLLED`: `kmRemaining > 30` and `gapSeconds <= kmRemaining * 5` (~85%–95% effective CP).
    - `URGENT`: `kmRemaining <= 30` with an active breakaway ahead, OR `gapSeconds > kmRemaining * 5` (100%–108% effective CP, 60–90s turns).
    - `FULL_GAS`: `kmRemaining <= 15` with an active breakaway ahead, OR `gapSeconds > kmRemaining * 6.5` (108%–115% effective CP, sacrificial pulls to `< 10%` W').
- **Coalition Eligibility & 1–2 Domestiques Per Team:**
  - *Chosen Approach:* Include all Team/Stage/Season peloton squads with (1) zero riders in the leading breakaway, (2) at least one protected leader (Sprinter, Classics/Puncheur, or GC contender relevant to the stage) in the peloton, and (3) either `URGENT`/`FULL_GAS` state or a high-threat rider in the breakaway. Assign 1 domestique per team in `CONTROLLED`, expanding to **1–2 non-leader domestiques** per coalition team in `URGENT`/`FULL_GAS` so 3+ teams form a deep, self-replenishing front rotation.
  - *Player Squad Override Rule:* Include player AI domestiques in coalition selection only when no active player Team Order overrides them; once the player selects an explicit Team Order, that order strictly governs the player's squad.
- **Zero Front-Rider Bottlenecking:**
  - *Chosen Approach:* In `URGENT` and `FULL_GAS`, continuously monitor the active front puller's W' ratio (`< 10%`) and live speed relative to target chase speed. The instant a front puller drops below `10%` W', bonks, or sags materially below target chase pace, immediately transition them to `rotating-off` on the drop-back shoulder and promote the freshest queued coalition domestique onto the nose—preventing a tired rider from choking the entire peloton behind them.
- **Protected Leader Shelter & Final-8 km Last Resort:**
  - *Chosen Approach:* Protected leaders remain strictly in the draft behind the chase train during `CONTROLLED`, `URGENT`, and `FULL_GAS`. A leader only burns W' to pull/bridge directly when their team has **zero active domestiques left** in the peloton AND `kmRemaining <= 8`.
- **Flat & Rolling Speed Advantage:**
  - *Chosen Approach:* Tune front-pull effort (`100%–108%` CP in `URGENT`, `108%–115%` CP in `FULL_GAS`), pack cohesion guardrails, and draft recovery in wheels 2–4 (~30%–35% aero savings) so a rotating 3–4 domestique train sustains roughly **3–5 km/h higher speed** than a solo attacker riding comparable effort on flat and rolling roads, steadily reeling in late attacks.

---

## 4. Technical Architecture & Data Strategy

```
                    ┌──────────────────────────────────────────┐
                    │   Peloton Chase State Evaluator (15–20s) │
                    │  Inputs: kmRemaining, gapSeconds,        │
                    │  breakaway threat, active mode (Team)    │
                    └────────────────────┬─────────────────────┘
                                         │
                 ┌───────────────────────┼───────────────────────┐
                 ▼                       ▼                       ▼
         [ CONTROLLED ]             [ URGENT ]              [ FULL_GAS ]
         >30km & <=5s/km        <=30km or >5s/km        <=15km or >6.5s/km
         85%–95% eff. CP        100%–108% eff. CP       108%–115% eff. CP
         1 dom / team           1–2 doms / team         1–2 doms / team
                                60–90s turns            Sacrificial (<10% W')
                                         │
                                         ▼
                    ┌──────────────────────────────────────────┐
                    │       Multi-Team Chase Coalition         │
                    │ • Excludes teams with rider in breakaway │
                    │ • Requires relevant protected leader     │
                    │ • Auto-adds un-ordered player doms       │
                    │ • Elects 1–2 fresh non-leader domestiques│
                    └────────────────────┬─────────────────────┘
                                         │
             ┌───────────────────────────┼───────────────────────────┐
             ▼                           ▼                           ▼
┌─────────────────────────┐ ┌─────────────────────────┐ ┌─────────────────────────┐
│ Paceline & Anti-Bottle  │ │ Protected Leader Gate   │ │  Race Radio & Feed      │
│                         │ │                         │ │                         │
│ • 60–90s turns (URGENT) │ │ • Leaders shelter in    │ │ • Escalation callouts:  │
│ • Instant peel-off at   │ │   draft behind train    │ │   "Peloton ramps up the │
│   <10% W' or speed sag  │ │ • Direct leader chase   │ │   chase — N teams..."   │
│ • Bypasses W'/glycogen  │ │   only when 0 doms left │ │ • Full-gas pull alerts: │
│   preservation in train │ │   AND kmRemaining <= 8  │ │   "[Rider] goes full    │
│ • 30–35% draft recovery │ │                         │ │   gas on the front..."  │
└─────────────────────────┘ └─────────────────────────┘ └─────────────────────────┘
```

### Core Components & Integration Flow
1. **Chase State & Threat Evaluation:**
   - Extend the peloton breakaway threat assessment with explicit `chaseState: 'CONTROLLED' | 'URGENT' | 'FULL_GAS'` computed from the fixed 30 km / 15 km and `5.0 s/km` / `6.5 s/km` catch-rate rules, evaluated on a 15–20s interval with immediate upward escalation and clean downward hysteresis.
2. **Coalition Selection & Player Order Integration:**
   - Upgrade team coalition election and domestique assignment so all qualifying teams (no rider in leading breakaway + protected stage-relevant leader in peloton) join the chase coalition in Team/Stage/Season modes, contributing 1–2 non-leader domestiques each (including player AI domestiques whenever no explicit Team Order overrides them).
3. **Sacrificial Domestique Pacing, Rotation & Leader Sheltering:**
   - Update front-tractor wattage targets to match the three bands (`85%–95%` CP in `CONTROLLED`, `100%–108%` CP in `URGENT`, `108%–115%` CP in `FULL_GAS`), overriding standard W' recovery hysteresis and bonk-avoidance governors for active chase-train domestiques while keeping Season Mode fatigue/`stageLoad` tracking intact.
   - Update paceline rotation timing to 60–90s turns in `URGENT`, and enforce immediate shoulder peel-off whenever a pulling domestique drops below `10%` W', bonks, or sags below target chase speed so the next fresh coalition domestique takes the wind seamlessly.
   - Gate protected leader chase/bridge participation in Team/Stage/Season pelotons so leaders stay sheltered unless `remainingTeamDomestiques === 0 && kmRemaining <= 8`.
4. **Race Feed / Ticker Notifications:**
   - Expand the peloton chase radio state machine to distinguish `CONTROLLED` -> `URGENT` -> `FULL_GAS` escalations and sacrificial front-pull announcements with cooldown gating so notifications feel sharp and timely without spamming.
5. **Verification & Physics Speed Validation:**
   - Add automated unit and closed-loop multi-rider simulation tests covering:
     - Exact `CONTROLLED` / `URGENT` / `FULL_GAS` trigger transitions at 35 km, 28 km, 15 km, `> 5 s/km`, and `> 6.5 s/km`.
     - Coalition membership (excluding breakaway teams, including multi-team 1–2 doms/team, player squad auto-join vs Team Order override, Solo Mode exclusion).
     - Sacrificial pull wattage bands, `< 10%` W' / speed-sag immediate peel-off without bottlenecking, and protected leader sheltering until `<= 8 km` with zero domestiques left.
     - Closed-loop flat and rolling speed verification proving a 3–4 rider rotating domestique train sustains ~3–5 km/h higher speed than a solo attacker at comparable effort and closes a late breakaway cleanly.
     - Race Radio escalation ticker output for both `URGENT` and `FULL_GAS` transitions.
