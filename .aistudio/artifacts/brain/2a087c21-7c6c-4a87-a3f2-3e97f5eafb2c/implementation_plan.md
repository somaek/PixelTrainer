# Implementation Plan: Intermediate Sprint & KOM Banner Contest Resolution

## Goal
Ensure AI riders contesting intermediate Sprint and KOM banners treat their effort as a bounded sprint to the banner line rather than an open-ended breakaway attack. Once a rider crosses the targeted banner (or all available points at that banner have been claimed), they will sit up and drift back into their group—unless they are already in an established breakaway group or hold an active breakaway stage job / team order.

---

## Root Cause Analysis
1. **Shared `targetRole === 'attack'` Without Banner Context**:
   - When riders launch for an intermediate Sprint or KOM banner in `src/game/ai.ts` (within ~200m–380m of the banner), `computeAiDecision` returns `role: 'attack'` and sets `attackCommitTimer = 4.0`.
   - On subsequent simulation ticks, the **Active Attack Persistence** block (`computeAiDecision`, lines 2123–2219) intercepts any rider with `rider.targetRole === 'attack'` and forces them to keep drilling at `1.55 * CP` until their W' drops to 22% or transitions them into a settled breakaway (`role: 'pull'` at `1.03–1.08 * CP`) if they open a `>= 20m` gap.
2. **False Breakaway Pass Reactions**:
   - In `evaluateGroupAttackPasses` and `triggerTacticalAttackResponse`, any rider with `targetRole === 'attack'` and no `attackReactionTargetId` is treated as launching a primary breakaway attack, prompting rival markers and chasers to jump on their wheel and continue chasing after the banner.

---

## Proposed Changes

### 1. Track Active Banner Contest Target on `RiderState` (`src/game/types.ts` & `src/game/stageRace.ts`)
- Add optional fields to `RiderState` in `src/game/types.ts`:
  - `contestingBannerId?: string` — ID of the intermediate Sprint or KOM banner the rider is actively sprinting for.
  - `contestingBannerDistanceMeters?: number` — Exact course distance (in meters) of the contested banner.
  - `contestingBannerType?: 'sprint' | 'kom'` — Type of the contested banner.
  - `postBannerDriftTargetGroupId?: string` — Group ID (or peloton anchor) the rider launched from so they can ease up and drift back into their group after crossing the line if their sprint opened a small gap.
- Persist and restore these optional fields in stage/season mid-race snapshots (`src/game/stageRace.ts`).

### 2. Tag All Intermediate Sprint & KOM Banner Launches (`src/game/ai.ts`)
- Add a helper `startBannerContestSprint(rider, banner, myGroup)` called whenever a rider launches a standing sprint for an intermediate Sprint or KOM banner:
  - In `canPersistFollowAttack` / `canChooseAttack` when `isUnder200mContesting` is triggered by an upcoming Sprint or KOM banner (distinguishing banner sprints from final `< 200m` finish-line sprints).
  - In `stageJob === 'breakaway'` (`teamTarget === 'sprint'` / `'kom'` banner sprints).
  - In `stageJob === 'protect-sprint'` and `stageJob === 'protect-kom'`.
  - In `stageJob === 'earn-sprint-points'` and `stageJob === 'earn-kom-points'`.
  - In legacy `teamTarget === 'sprint'` and `teamTarget === 'kom'` banner sprints.
- Clear `contestingBannerId` / `contestingBannerDistanceMeters` whenever a rider initiates a genuine non-banner breakaway or GC climb attack.

### 3. Resolve Banner Sprints at the Line & Sit Up to Regroup (`src/game/ai.ts`)
- In `computeAiDecision`, prior to the generic Active Attack Persistence block:
  - **While still before `contestingBannerDistanceMeters`** (and points remain unclaimed at that banner):
    - Keep the rider sprinting toward the banner (`calculateSprintPower(rider)` for sprint banners or `1.48 * CP` for KOM banners, `posture: 'standing'`, `role: 'attack'`) so they finish their kick all the way to the line.
  - **Once `rider.distance >= contestingBannerDistanceMeters` (or `getRemainingBannerPointsPlaces === 0`)**:
    - Clear `contestingBannerId`, `contestingBannerDistanceMeters`, `contestingBannerType`, and `attackCommitTimer`.
    - **Check Breakaway Continuation Eligibility**:
      - A rider continues pushing after the banner **only** if:
        1. They are already in an established breakaway front group (`myGroupIdxGlobal === 0`, `groups.length >= 2`, small front group `<= 8` riders with a `>= 20m` gap over the group behind), **or**
        2. They are assigned `rider.stageJob === 'breakaway'` or `rider.playerOrderedBreakaway === true` (Team Order Command 4), **or**
        3. On a KOM climb, they have `rider.stageJob === 'gain-gc'` on the biggest climb of the stage.
      - If eligible to continue in the breakaway: transition cleanly to breakaway rotation (`role: 'pull'`) or normal breakaway job execution rather than sitting up.
    - **Sit Up & Drift Back into Group (Default for Peloton / Non-Breakaway Contenders)**:
      - If the rider opened a gap ahead of the group they sprinted out of (`gapOffFront > 3.5m` or solo ahead of the trailing group within `65m`), enter a brief post-banner sit-up (`role: 'recover'` or soft `'draft'` on the hoods at `~0.55–0.65 * CP`) until the group catches back up to their wheel, then resume normal group `'draft'`.
      - If still inside their group, immediately transition to `role: 'draft'` (`posture: 'hoods'`) at pack draft wattage.

### 4. Prevent Non-Breakaway Banner Sprints from Triggering Breakaway Chase Chains (`src/game/ai.ts`)
- In `evaluateGroupAttackPasses` and `triggerTacticalAttackResponse`:
  - If an attacker has `contestingBannerId` set (sprinting strictly for an upcoming banner within ~380m) and is **not** a breakaway job rider, do not trigger long-range `chaseCommitTimer = 10.0` pack breakaway chases; only rival sprint/KOM contenders contesting the same banner respond for the points.

---

## Verification Plan
- Add unit tests in `src/game/ai.test.ts` covering:
  1. A sprinter (`stageJob: 'earn-sprint-points'` / `protect-sprint`) sprinting within 300m of an intermediate sprint banner stays in sprint mode to the line, then immediately sits up / transitions to `draft` or `recover` after crossing the banner instead of continuing to attack.
  2. A rider who opens a 15–25m gap winning an intermediate sprint out of the peloton sits up (`recover` / soft `draft`) to drift back into the peloton rather than declaring `"Breakaway established! Settle in!"`.
  3. A rider with `stageJob: 'breakaway'` (or `playerOrderedBreakaway: true`, or already in an established front breakaway group) contesting an intermediate sprint or KOM banner continues working in the breakaway after crossing the banner.
  4. A KOM contender (`stageJob: 'earn-kom-points'` / `protect-kom`) eases up into `draft`/`recover` after cresting the KOM banner.
- Run `compile_applet` and `lint_applet` to verify zero TypeScript or lint errors.
