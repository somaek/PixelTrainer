# Disciplined Small-Group Paceline Rotation, Auto-Drop Rotate Off & Slacker Visibility

Upgrade small-group paceline mechanics (2–8 riders) and the player Rotate Off (`[O]`) system so rotations behave like real-world road race echelons: crisp 12–25s turns scaled by group size, brief 3s token pulls from slackers before dropping to the tail, reliable automatic drop-back that slots working riders directly behind the last working wheel (ahead of slackers), and clear HUD + on-road visibility of the turn queue and who is slacking.

## User Review & Critical Decisions

> [!IMPORTANT]
> The following design choices were confirmed during our clarification step and govern this implementation:

- **Confirmed Decision 1 — Slacker Behavior in Small Groups (2–8 Riders)**: Riders who are sitting in (`draft` / `recover`) remain in the circular turn order but take only brief **3-second token pulls** (`Taking 3s token pull!`) when they reach the front, then drop all the way to the very back (tail) of the group behind all working pullers.
- **Confirmed Decision 2 — Auto-Drop Rotate Off & Smart Slotting**: Pressing `[O]` Rotate Off (or completing a pull turn) automatically regulates the rider's drop-back speed in the bottom drop channel (`+0.68 / +0.70`) and guides them cleanly onto the wheel of the **last working rider**—slotting in **ahead of any sit-in slackers**—with a protective tail-catch buffer so rotating riders never stall mid-line or get spat off the back of the group.
- **Confirmed Decision 3 — Crisp Group-Scaled Turn Durations (12–25s)**: Standard pull durations in small race groups (2–8 riders, outside custom Group Ride settings and large peloton chase coalitions) scale by active group size between **12s and 25s** so turns rotate frequently and dynamically.
- **Confirmed Decision 4 — Dual Slacker & Queue Visibility (HUD Strip + On-Road Badges)**:
  1. **Ordered Paceline Queue Strip**: A compact horizontal turn-order strip in the HUD showing the live rotation sequence (`#1` -> `#2` -> `#3` ...) with role/slacker indicators (`PULL`, `NEXT`, `WORK`, `SLACK`, `ROT`).
  2. **On-Road Rider Badges & Stagger**: On-road pixel canvas status badges above riders in small groups (`PULL`, `ROTATE`, and `SIT-IN` / `SLACK` for non-working riders) paired with a subtle rear/lateral stagger so wheel-suckers stand out on the asphalt.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces the loose, distance-scrambled small-group turn logic and timer-only player Rotate Off with a disciplined circular paceline state machine and guided drop-back controller.
- **Target Audience / Persona**: Players racing in breakaways, elite front selections, small chase groups (2–8 riders), or tactical team races—across both Smart Trainer/Manual mode and Tactical AI-assisted mode.
- **Key Value**:
  - Pressing `[O]` Rotate Off reliably swings your rider into the bottom channel, eases pace automatically to drift down the line, and merges back into the draft pocket right behind the last working puller and in front of sit-in slackers.
  - Small groups maintain an authentic circular queue where working riders share crisp 12–25s turns up front while slackers take reluctant 3s token pulls and sink to the tail.
  - Both the HUD paceline strip and on-road rider tags make it immediately obvious who is pulling their weight and who is sitting on.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Active Pull & Crisp Rotation (12–25s)**: When riding in a 2–8 rider group, the active puller sets the pace for a crisp turn (e.g., 15s in a 2–3 rider break, 20s in a 4–5 rider group, 25s in a 6–8 rider group) while the 2nd wheel receives the `UP NEXT` countdown.
  2. **Auto-Drop Rotate Off (`[O]` or Turn Expiry)**: Whether triggered manually via `[O]` / the HUD button or automatically when the pull timer hits `0s`, the rider swings to the bottom drop lane (`+0.68`), automatically decelerates by `~2.2–2.8 km/h` relative to the working line, tracks the rear wheel of the **last working rider**, and merges back to center (`0.0`) directly ahead of any sit-in slackers. Pressing `[O]` a second time during the drop cancels early and slots into the nearest safe gap.
  3. **Slacker Token Pulls (3s) & Tail Demotion**: When a sit-in rider (`targetRole === 'draft'`) is forced onto the front, they take a brief **3.0s token pull** (with a `TOKEN 3s` / `SIT-IN` callout) before swinging off and dropping past every working rider all the way to the tail of the group.
  4. **Identifying Slackers & Yelling (`[Y]`)**: The player sees each group member's stance in the ordered HUD Paceline Strip and on-road `SIT-IN` badges, and can press `[Y]` Yell to pressure slackers into switching to full working pulls.

- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Retro-modern 16-bit broadcast telemetry HUD (`#121824` deep navy slate surface, `#2C3B59` structural borders, crisp pixel/monospace tabular typography) matching the existing race cockpit.
  - *Color Palette & Semantic Cues* (always paired with explicit text labels for non-hue-only clarity):
    - **Active Puller (`PULL`)**: Emerald (`#34D399`) when in-zone or Gold (`#FFD700`) with remaining seconds.
    - **On Deck (`NEXT`)**: Amber (`#FBBF24`) highlighting the 2nd-wheel rider about to pull through.
    - **Working Rotation (`WORK`)**: Cool sky-slate (`#E0F2FE`) for cooperating riders in the queue.
    - **Slacker / Wheel-Sucker (`SIT-IN` / `SLACK`)**: High-contrast coral-amber warning (`#FB7185` / `#F59E0B`) so non-contributors stand out in the queue strip and on the road.
    - **Rotating Off (`ROT`)**: Cyan (`#00E5FF`) while dropping back in the bottom channel.
  - *Typography & Hierarchy*: Monospace tabular numerals (`font-mono tabular-nums`) for turn countdowns, queue indices (`#1`, `#2`), and gap/drop progress; single-line `whitespace-nowrap` chip items with clean typographic separators.

- **Interactive Feedback & Motion**:
  - Smooth `requestAnimationFrame` progress bar during auto-drop showing distance remaining to the target slotting wheel (replacing the arbitrary static 5s timer bar when tracking a target wheel).
  - On-road canvas tags above small-group AI riders dynamically switch between `PULL` (gold), `ROTATE` (orange), `TOKEN 3s` (amber), and `SIT-IN` (slate/rose border) with a subtle `+0.14` rear-echelon lane offset on slacking riders at the tail.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Physical-Target Auto-Drop Instead of Blind 5-Second Timer**:
  - *Chosen Approach*: Guide the rotating-off player (in both Tactical mode and Smart Trainer/Manual mode) using a smooth target-wheel drop controller that eases speed by `~2.2–2.8 km/h` below the paceline until the rider's front wheel clears the rear wheel of the **last working puller**, then automatically merges back into line (`0.0`) and matches draft speed so the player is never dropped off the back. Keep a safety cap timer (`8.0s` max) as a fallback.
  - *Why*: Previously, pressing `[O]` only set a 5-second lane timer without regulating speed in Tactical mode or protecting the tail wheel on a Trainer, causing riders to either merge back into the front/middle of the pack or lose the group entirely.
  - *Alternatives Considered*: Pure manual coasting without speed/merge assistance was rejected because small speed mismatches at 45 km/h either overshoot the tail in 2 seconds or fail to drop past 2nd wheel in 5 seconds.

- **Decision 2 — Persistent Circular Queue Order with Working Tier Ahead of Slacker Tier**:
  - *Chosen Approach*: Maintain the paceline turn order incrementally rather than overwriting `pacelineState.queue` by raw road distance on every 60Hz tick, and partition drop-back targets so working riders (`pull`) always slot ahead of sit-in slackers (`draft`/`recover`) while slackers take 3s token pulls and drop behind the entire group.
  - *Why*: Preserves a predictable, readable rotation sequence (`#1 -> #2 -> #3`) and prevents slackers from scrambling the middle of the working train.

- **Decision 3 — Group-Size Scaled Turn Durations (12–25s) with Legacy Test Compatibility**:
  - *Chosen Approach*: Scale small-group race pull durations by active group size (`2 riders: 15s`, `3 riders: 18s`, `4–5 riders: 22s`, `6–8 riders: 25s`, and `3.0s` token pulls for sit-in slackers), while keeping `all-sit-in` tempo turns at `30.0s` and Group Ride turns bound to the user's configured slider (`15s–120s`).
  - *Why*: Delivers brisk, realistic small-group echelon rotation while preserving all special-mode invariants.

---

## 4. Technical Architecture & Data Strategy

### Architecture & Component Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        60Hz Race Simulation Loop                            │
│                                                                             │
│  ┌───────────────────────────────────────────────────────────────────────┐  │
│  │ Paceline & Rotation Engine                                            │  │
│  │  • Group-scaled pull duration (12–25s) + 3.0s slacker token pulls     │  │
│  │  • Persistent turn queue (working rotation tier -> slacker tail tier) │  │
│  │  • Auto-Drop Rotate Off controller (target last working wheel,        │  │
│  │    regulated -2.5 km/h drop speed, tail-catch velocity guard)         │  │
│  └──────────────────┬─────────────────────────────────┬──────────────────┘  │
│                     │                                 │                     │
│                     ▼                                 ▼                     │
│  ┌─────────────────────────────────────┐  ┌──────────────────────────────┐  │
│  │ Player Pull & Paceline Strip State  │  │ 2D Road Canvas Renderer      │  │
│  │  • Evaluates turn state & watts     │  │  • Draws PULL / ROTATE /     │  │
│  │  • Builds ordered PacelineQueueItem │  │    TOKEN 3s / SIT-IN badges  │  │
│  │    list (role, slacker flag, turn)  │  │  • Subtle slacker lane bias  │  │
│  └──────────────────┬──────────────────┘  └──────────────────────────────┘  │
└─────────────────────┼───────────────────────────────────────────────────────┘
                      ▼
       ┌──────────────────────────────────────────────────────┐
       │ TargetWattageMeterHud & Small-Group Paceline Strip   │
       │  • Horizontal Target Wattage Bar + Auto-Drop Progress│
       │  • Ordered Paceline Turn Strip (#1 PULL · #2 NEXT ·  │
       │    #3 WORK · #4 SLACK) + [O] Rotate Off button       │
       └──────────────────────────────────────────────────────┘
```

### Data Model & State Additions

1. **Ordered Paceline Queue Snapshot (`PacelineQueueMemberSummary`)**:
   - Exposed on `PlayerTargetWattageMeterState` (so the HUD strip renders with zero extra lookups):
     - `id: string`
     - `shortName: string`
     - `isPlayer: boolean`
     - `isTeammate: boolean`
     - `queueRank: number` (`1..N`)
     - `status: 'pulling' | 'up-next' | 'working' | 'slacking' | 'token-pull' | 'rotating-off'`
     - `pullContributionPct: number` (percentage of group pull time or working status)
2. **Auto-Drop Rotate Off Tracking on `RiderState`**:
   - Track `rotateOffTargetRiderId?: string | null` and `rotateOffInitialGapMeters?: number` during `triggerPlayerRotateOff` and turn completion so the HUD progress bar and auto-drop speed controller know the exact target wheel (last working rider) and fraction of drop-back completed (`0% -> 100%`).

### Interactive Component & State Mapping

- **`[O]` Shortcut / HUD Rotate Off Button (`triggerPlayerRotateOff`)**:
  - When pressed while pulling or in line: sets `pacelinePhase = 'rotating-off'`, identifies the **last working rider** in the group (or group tail if no other working riders exist), hands `activePullerId` to the next queued rider, steers into the bottom drop channel (`+0.68`), and engages the auto-drop speed regulator until the player's front wheel clears the target rider's rear wheel (`player.distance <= targetRider.distance - BIKE_LENGTH`), then automatically merges to `0.0` ahead of any sit-in slackers and matches the target rider's draft speed.
  - When pressed again while already rotating off: immediately cancels the drop-back and merges safely into the current gap at `0.0`.
- **Small-Group Paceline Strip in HUD**:
  - Visible whenever the player is in a small group (`2–8 riders`) or whenever the Target Wattage Meter is active.
  - Displays the ordered sequence of riders in the rotation with single-line unboxed/compact status tags (`#1 Vermeersch PULL 14s` · `#2 You NEXT` · `#3 Pedersen WORK` · `#4 Philipsen SLACK 3s`), updating live as riders pull through or drop back.
