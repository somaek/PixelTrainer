# Physiology-Based Season Fatigue & Glycogen Model

Refactors the legacy binary (`-20% W'` below 40% glycogen) Season Mode fatigue system into a continuous `0–100` physiological strain and recovery model driven by cumulative in-stage W' expenditure and ending glycogen depletion. Applies effective Critical Power, W', Sprint Power, and Starting Glycogen penalties to all participating riders—including the chosen player rider and their live smart-trainer power-duration curve mapping—while surfacing clear visual indicators and stat previews across Roster Selection and Stage Start screens.

### User Review & Critical Decisions

> [!IMPORTANT]
> The following architectural and gameplay decisions were confirmed during clarification and govern the implementation:

- **Confirmed Decision 1 — Post-Stage Strain & Recovery Order**: At the conclusion of a stage race stage, each active racer first accrues `+stageLoad` from the completed stage, and then immediately receives the applicable transition recovery (`-5` overnight between consecutive stages, or `-15` on the Rest Day midway through the 10-stage Grand Tour after Stage 5) so their updated fatigue is ready for the next stage start.
- **Confirmed Decision 2 — Division-Wide Scope (User & AI Rivals)**: Persistent `fatigue` (`0` to `100`) and `startingGlycogenPct` (`0.80` to `1.00`), along with pre-race stat penalties and skipped-event recovery rules, are tracked and applied to every WorldTour rider in the active division (both the player's squad and AI rival teams).
- **Confirmed Decision 3 — Smart Trainer Player Telemetry**: When riding on a real Smart Trainer, the player rider's cumulative W' burned (`totalWPrimeBurned`) and ending glycogen (`endGlycogenPct`) are tracked in the background from their scaled pro wattage against their effective CP and W' without artificially capping or force-bonking live trainer input during the stage.
- **Confirmed Decision 4 — Universal Stage Race Glycogen Carry-Over**: The new `< 25%` overnight glycogen carry-over rule (scaling linearly from `80%` starting glycogen at `0%` remaining up to `100%` at `25%+` remaining) replaces the legacy 75%-deficit replenishment rule across both Season Mode stage races and standalone Stage Races.

---

### 1. Overview & Core Concept

- **What It Does**:
  - Replaces the old boolean fatigue flag with a continuous `fatigue` score (`0–100`, default `0`) and `startingGlycogenPct` (`0.80–1.00`, default `1.0`) for every rider in the division.
  - Accumulates `totalWPrimeBurned` (sum of all W' depletion ticks in Joules) and records `endGlycogenPct` (`0.0–1.0`) for every participating rider across every race or stage.
  - Computes post-stage strain `stageLoad = ((1 - endGlycogenPct) * 12) + ((totalWPrimeBurned / baseWPrimeMax) * 4)`, updates rider fatigue, and applies structured recovery across stage transitions, the Grand Tour rest day after Stage 5, and skipped events across the 26-day Season calendar (two 5-stage races, six Classics/Monuments, and the 10-stage Grand Tour).
  - Applies pre-race physiological penalties to effective Critical Power (up to `-8%`), effective W' Maximum (up to `-30%`), effective Sprint Power (up to `-20%`), and Starting Glycogen (`80%–100%`), directly affecting both in-race simulation physics and how the player's real smart-trainer watts map onto the chosen pro's power curve.
- **Target Audience / Persona**:
  - Tactical cycling managers and smart-trainer athletes campaigning through the 9-event (26-day) WorldTour Season who want deep, authentic physiological rotation decisions across Classics, 5-stage races, and the 10-stage Grand Tour.
- **Key Value**:
  - Eliminates binary threshold cliffs (`39%` vs `40%` glycogen) in favor of realistic physiological wear-and-tear where deep anaerobic surges and empty glycogen tanks compound across multi-day tours, rewarding smart domestique pacing, nutrition, and squad rotation.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Season Hub & Team Roster Review**: In the Season Headquarters, the player inspects their full team roster and individual standings. Each rider displays a color-coded Fatigue badge/bar (`0–100`) and a breakdown of their current effective CP, W', Sprint Power, and Starting Glycogen %.
  2. **Pre-Event 5-Rider Roster Selection**: Before launching a Classic, Monument, or Stage Race, the player selects their 5-rider lineup. Each rider card in both the active 5-rider squad and the team roster pool shows their current `fatigue` (`0–100`) with a visual severity bar/badge (Green / Yellow / Orange / Red) and a compact stat preview / tooltip detailing exact penalties (`CP`, `W'`, `Sprint`, and `Start Glycogen %`). An `"Auto-Pick 5 Freshest Riders"` button prioritizes low-fatigue riders while preserving team role balance.
  3. **Stage Start / Team Briefing & Start Line Pairing**: Prior to rolling out on a stage or Classic, the pre-stage briefing and start-line pairing screens display each squad rider's current fatigue and effective penalized stats. For the player's chosen rider, the Start Line Pairing summary and Power Curve conversion reflect the rider's effective (fatigue-adjusted) CP, W', and Max Sprint wattage.
  4. **In-Stage Simulation & Post-Race Settlement**: During the race, every W' depletion tick adds to `totalWPrimeBurned`, while metabolic expenditure drains glycogen from its initialized `100 * startingGlycogenPct` starting tank. At the finish line, post-stage results summarize points earned, `stageLoad` accrued, overnight/rest-day recovery applied, and any riders carrying an overnight glycogen penalty (`< 25%` finish glycogen) into tomorrow's stage.

- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Crisp retro-modern cycling telemetry HUD combining arcade pixel headers with high-contrast monospace tabular numerals (`tabular-nums`) for rapid physiological scanning.
  - *Color Palette & Mood*: Deep midnight navy surfaces (`#0B0F1A`, `#121824`, `#1A2234`) with `#2C3B59` structural borders, paired with semantic 4-tier fatigue severity indicators:
    - **Fresh (`0–19` Fatigue)**: Emerald (`text-emerald-300`, `bg-emerald-500`) — minimal penalty.
    - **Moderate (`20–44` Fatigue)**: Yellow/Amber (`text-amber-300`, `bg-amber-400`) — noticeable anaerobic trim.
    - **Heavy (`45–69` Fatigue)**: Orange (`text-orange-300`, `bg-orange-500`) — significant CP/W'/Sprint reduction.
    - **Critical (`70–100` Fatigue)**: Rose/Red (`text-rose-300`, `bg-rose-500`) — severe physiological depletion.
  - *Typography & Hierarchy*: Pixel display headers for modal titles and section kickers, paired with monospace tabular figures (`tabular-nums`) for wattage, kJ, and percentage deltas so base-vs-effective comparisons align cleanly across rows.
  - *Component Styling & Layout*: Compact inline fatigue meter bars paired with explicit numerical labels (`FATIGUE 34/100`) and concise stat delta previews (`CP 412W (-3%) · W' 17.9kJ (-10%) · Spr 1210W (-7%) · Glyc 100%`) plus rich hover tooltips showing base vs. effective values.

- **Interactive Feedback & Motion**:
  - Immediate recalculation of the chosen player rider's effective power curve target when switching the `"YOU"` rider assignment in Roster Selection or Team Briefing.
  - Smooth width transitions on fatigue progress bars and clear post-stage delta summaries in the Race Results and Tour Standings modals.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Unmodified Base Stats Preservation on Rider Definitions**
  - *Chosen Approach*: Store explicit `baseCriticalPower`, `baseWPrimeMax`, and `baseMaxSprintPower` fields on `RiderState` and `TourLockedRiderDef` alongside the active `criticalPower`, `wPrimeMax`, and `maxSprintPower`.
  - *Why*: Guarantees that multi-stage races never double-compound fatigue penalties across consecutive days, and allows the UI and post-stage formula (`totalWPrimeBurned / baseWPrimeMax`) to reference the true unmodified baseline at any point.
  - *Alternatives Considered*: Re-looking up the static pro database on every frame/stage—passed over because custom/modified rosters or mid-stage snapshots could drift if not self-contained on the rider state.

- **Decision 2: Live Player Power Curve Mapping Against Effective Stats**
  - *Chosen Approach*: Feed the chosen player rider's fatigue-penalized `criticalPower`, `wPrimeMax`, and `maxSprintPower` into `scaleRealWattsToPro`, `unscaleProWattsToReal`, and the Start Line Pairing readout—as well as AI Auto Sim and Manual Sim watt targets for the player rider.
  - *Why*: When the player chooses to ride as a fatigued star in Season Mode, their real-world smart-trainer effort maps onto the fatigued pro's effective physiological ceiling (`baseCP * (1 - 0.08 * f)`, `baseWPrimeMax * (1 - 0.30 * f)`, `baseSprintPower * (1 - 0.20 * f)`), making fatigue tangibly felt on the bike while keeping sub-CP and anaerobic duration matching consistent with the simulation engine.
  - *Alternatives Considered*: Only penalizing AI teammates while leaving the player's pro curve unpenalized—rejected because the prompt explicitly requires fatigue to apply to the chosen player rider and affect how the user's power maps onto the pro power curve.

- **Decision 3: Smart Trainer Shadow Physiology Tracking for Season Strain**
  - *Chosen Approach*: While a smart-trainer player's live mechanical output remains directly controlled by their trainer pedals (no forced bonk throttle), track their physiological W' balance, cumulative `totalWPrimeBurned`, and metabolic glycogen depletion from their scaled pro watts on every simulation tick.
  - *Why*: Produces authentic `totalWPrimeBurned` and `endGlycogenPct` telemetry at the finish line for the player's rider so their post-stage `stageLoad` and overnight glycogen carry-over obey the exact same physiological equations as AI riders.
  - *Alternatives Considered*: Using raw trainer kJ above user CP—passed over because `stageLoad` normalizes by `baseWPrimeMax` (pro Joules) and requires pro-scaled glycogen percentage at the finish.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     SEASON & STAGE RACE PERSISTENT STATE                     │
│  ┌────────────────────────────────────┐  ┌────────────────────────────────┐  │
│  │ SeasonSaveData                     │  │ StageRaceSaveData              │  │
│  │ • fatiguedRiderIds (0..100, glyc)  │  │ • lockedRoster (base & eff)    │  │
│  │ • calendar (26-day / 9-event)      │  │ • riderStats (lastGlycogenPct) │  │
│  └─────────────────┬──────────────────┘  └───────────────┬────────────────┘  │
└────────────────────┼─────────────────────────────────────┼───────────────────┘
                     │                                     │
                     ▼                                     ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                  PRE-RACE PHYSIOLOGICAL PENALTY ENGINE                       │
│  f = fatigue / 100                                                           │
│  • Effective CP      = baseCP * (1 - 0.08 * f)                               │
│  • Effective W' Max  = baseWPrimeMax * (1 - 0.30 * f)                        │
│  • Effective Sprint  = baseSprintPower * (1 - 0.20 * f)                      │
│  • Starting Glycogen = 100% * startingGlycogenPct (80%..100%)                │
└─────────┬───────────────────────────────────┬────────────────────────┬───────┘
          │                                   │                        │
          ▼                                   ▼                        ▼
┌───────────────────────────┐   ┌───────────────────────────┐   ┌──────────────┐
│ ROSTER & BRIEFING UI      │   │ PLAYER POWER CURVE MAP    │   │ IN-STAGE SIM │
│ • SeasonHubModal          │   │ • scaleRealWattsToPro()   │   │ • W' Burn    │
│ • SeasonSquadSelectModal  │   │ • StartLinePairingModal   │   │   Accumulator│
│ • TeamBriefingModal       │   │ • Manual & Auto Sim Power │   │ • Glycogen   │
│   (0-100 Bar & Penalties) │   │   Targets                 │   │   Depletion  │
└───────────────────────────┘   └───────────────────────────┘   └──────┬───────┘
                                                                       │
                                                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                  POST-STAGE STRAIN & CALENDAR RECOVERY ENGINE                │
│  1. Active Racers:                                                           │
│     stageLoad = ((1 - endGlycogenPct) * 12) + ((totalWPrimeBurned / baseW')*4)│
│     fatigue = clamp(0, 100, fatigue + stageLoad)                             │
│  2. Stage-to-Stage / Rest Day / Event Completion Transitions:                │
│     • Overnight (Between Stages): fatigue - 5; startingGlycogenPct (<25%->80-100%)│
│     • Grand Tour Rest Day (After Stage 5 of 10): fatigue - 15 (all); glyc=1.0│
│     • Event Finish (Classic or Final Stage): startingGlycogenPct = 1.0       │
│     • Non-Roster Riders (Skipped Event):                                     │
│       Classic: -20 | 5-Stage Race: -45 | 10-Stage Race: reset to 0 (glyc=1.0)│
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State**:
  - **`SeasonRiderFatigueState`**:
    - `riderId: string`
    - `fatigue: number` (`0` to `100`, default `0`)
    - `startingGlycogenPct: number` (`0.80` to `1.00`, default `1.00`)
    - `lastGlycogenPercent: number` (`0` to `100`, last finish glycogen for telemetry display)
    - `lastStageLoad?: number` (most recent stageLoad added)
    - `lastTotalWPrimeBurned?: number` (Joules of W' burned in most recent stage)
    - `updatedAtEventIndex: number`
    - `updatedAtStageNumber?: number`
    - *(Backwards-compatibility normalization on save load converts any legacy `fatigued: true` boolean records without a numeric `fatigue` value into `fatigue: 35, startingGlycogenPct: 1.0` or `0` when false).*
  - **`RiderState` & `TourLockedRiderDef` & `MidStageRiderSnapshot`**:
    - Add `baseCriticalPower?: number`, `baseWPrimeMax?: number`, `baseMaxSprintPower?: number`.
    - Add `seasonFatigue?: number` (`0–100`) and `startingGlycogenPct?: number` (`0.80–1.00`).
    - Add `totalWPrimeBurned: number` (initialized to `0` at stage start, persisted in `MidStageRiderSnapshot`, and incremented on every simulation tick whenever `wResult.deltaJoules < 0` by `Math.abs(wResult.deltaJoules)`).

- **Mathematical Specifications**:
  - **Overnight Glycogen Carry-Over Formula (Stage Races)**:
    - Given `endGlycogenPct = clamp(0, 1, rider.glycogenPercent / 100)`:
    - If `endGlycogenPct < 0.25`:
      $$\text{startingGlycogenPct} = 0.80 + \left(\frac{\text{endGlycogenPct}}{0.25}\right) \times 0.20$$
    - Else:
      $$\text{startingGlycogenPct} = 1.00$$
    - On Classic completion, final stage completion of any stage race, or Rest Day after Stage 5 of a 10-stage race: `startingGlycogenPct = 1.00`.
  - **Pre-Race Effective Stats Helper (`computeEffectiveRiderStatsForFatigue`)**:
    - Given `baseCP`, `baseWPrimeMax`, `baseSprintPower`, `fatigue` (`0..100`), and `startingGlycogenPct` (`0.8..1.0`):
    - Let $f = \text{clamp}(0, 1, \text{fatigue} / 100)$:
      - `effectiveCP = Math.round(baseCP * (1 - 0.08 * f))`
      - `effectiveWPrimeMax = Math.round(baseWPrimeMax * (1 - 0.30 * f))`
      - `effectiveSprintPower = Math.round(baseSprintPower * (1 - 0.20 * f))`
      - `startingGlycogenPercent = Math.round(100 * clamp(0.8, 1.0, startingGlycogenPct) * 10) / 10`
  - **Recovery Transitions Across the 26-Day Calendar**:
    - **Classic / Monument Finish**:
      - Active participants: `fatigue = clamp(0, 100, prevFatigue + stageLoad)`, `startingGlycogenPct = 1.0`.
      - Non-participating riders in division (skipped Classic): `fatigue = Math.max(0, prevFatigue - 20)`, `startingGlycogenPct = 1.0`.
    - **Stage Race — Non-Final Stage `S` of `N` Finish**:
      - Active participants: accrue `stageLoad` (`fatigueAfterLoad = clamp(0, 100, prevFatigue + stageLoad)`).
      - Check Rest Day condition: If the tour has 10+ stages (or is the 10-stage Grand Tour) and `stageNumber === 5`:
        - Apply Rest Day recovery (`-15` fatigue) to **all** riders (or active racers after load, and non-participants if not applied at tour end; to prevent double-counting for non-participants, non-participants receive their full skipped-tour recovery `-45` for a 5-stage race or reset to `0` for the 10-stage race when skipped on Stage 1, while active racers receive `-15` and `startingGlycogenPct = 1.0` after Stage 5).
      - Otherwise (normal stage-to-stage overnight transition):
        - Active participants receive `-5` fatigue (`fatigue = Math.max(0, fatigueAfterLoad - 5)`) and overnight `startingGlycogenPct` (`0.80–1.00` if `endGlycogenPct < 0.25`, else `1.0`).
    - **Stage Race — Skipped Tour Recovery (Non-Roster Riders)**:
      - Applied once per stage race for riders not on the 90-rider locked tour roster:
        - Skipping a 5-Stage Race (`totalStages < 10`): `fatigue = Math.max(0, prevFatigue - 45)`, `startingGlycogenPct = 1.0`.
        - Skipping the 10-Stage Race (`totalStages >= 10` or slotType `'grand-tour'`): `fatigue = 0`, `startingGlycogenPct = 1.0`.
    - **Stage Race — Final Stage (`S === N`) Finish**:
      - Active participants: `fatigue = clamp(0, 100, prevFatigue + stageLoad)`, and `startingGlycogenPct = 1.0` before the next separate event.

- **Interactive Component & State Mapping**:
  - **Season Squad Selection (`SeasonSquadSelectModal`)**:
    - Displays each rider's `fatigue` (`0–100`) with a color-coded progress bar + badge (`Fresh` / `Moderate` / `Heavy` / `Critical`) and a stat preview showing effective `CP`, `W'`, `Sprint`, and `Start Glycogen %` along with percentage penalties (`-X% CP · -Y% W' · -Z% Spr`).
    - `"Auto-Pick 5 Freshest Riders"` sorts candidates by lowest `fatigue` and highest effective rating.
  - **Stage Start / Team Briefing (`TeamBriefingModal`) & Start Line Pairing (`StartLinePairingModal`)**:
    - On the Stage Start / Team Briefing screen (`TeamBriefingModal`), each squad slot displays the rider's current `fatigue` (`0–100`) badge/bar, starting glycogen percentage (`80%–100%`), and effective penalized stats (`CP`, `W'`, `Sprint`) with a detailed tooltip comparing base vs. effective values.
    - When launching to the Start Line Pairing modal (`StartLinePairingModal`), the selected player rider's effective CP, W', and Max Sprint Power are passed to the pro power curve converter and displayed with a fatigue penalty indicator when `fatigue > 0`.
  - **Season Hub (`SeasonHubModal`) & Post-Race Modals (`Modals`, `TourResultsModal`, `SeasonSetupModal`)**:
    - Replaces all legacy `-20% W'` / `<40% Glycogen` binary text and badges with the new `0–100` fatigue meter, average/peak squad fatigue counts, and post-stage `stageLoad` / recovery summary.
