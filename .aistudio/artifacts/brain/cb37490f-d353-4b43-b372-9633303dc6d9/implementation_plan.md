# Season Mode Fatigue-Aware AI Team Roster Scheduler

Replace legacy player-mirroring (`rival-match`) in Season Mode with an independent, fatigue-aware AI team manager scheduler that tracks full physiological fatigue across all division riders, tags team leaders for Tier 1 targets (Monuments and the 10-stage Tour de France), rests those stars ahead of priority events via a lookahead fatigue gate, and selects each AI team's 5-rider startlist using a course-fit Expected Value score.

## User Review & Critical Decisions

> [!IMPORTANT]
> The following design choices were confirmed during Phase 1 clarification and govern this implementation:

- **Scope of Scheduler Replacement**: Remove player-mirroring strictly in **Season Mode** so all 17 AI teams select their 5-rider squads independently via the fatigue-aware lookahead scheduler, while preserving the manual **Rival Match vs. Grand Tour Top 5** toggle in standalone Single Race and standalone Stage Race modes.
- **Dual-Tag Eligibility for Versatile Superstars**: Elite all-around superstars can hold **both** `TDF Leader` and `Classics Leader` tags simultaneously if they qualify for both top-2 team leader rankings, protecting them before both Monuments and the Tour de France.
- **GC-Caliber Threshold for `TDF Leader` Tagging**: Any team's top 1–2 riders by `baseCP` / climbing rating qualify as a `TDF Leader` if their phenotype includes **Climber** or **All-Rounder** (preventing pure sprinter/puncheur squads from benching their top riders for a Grand Tour GC they are not built to contend for).

---

## 1. Overview & Core Concept

- **What It Does**: Gives every AI WorldTour team in Season Mode an autonomous Directeur Sportif (DS) roster scheduler. AI teams track the exact same `0–100` fatigue and `0.80–1.00` starting glycogen state as the player's squad, look ahead 1–2 events on the 9-event calendar before Tier 2 races, rest their designated `TDF Leaders` and `Classics Leaders` if racing today would leave them arriving at an upcoming Tier 1 target with `> 20` fatigue, and pick their 5-rider squad using an Expected Value formula combining course profile fit, current freshness, and high-fatigue rotation risk.
- **Target Audience / Persona**: Season Mode players who want authentic WorldTour calendar dynamics—where superteams rotate deep B-squads in Tier 2 lead-up races to keep their stars fresh for Monuments and the Tour de France, while smaller Classics/ProTeams field their top punchers aggressively to farm points.
- **Key Value**: Eliminates artificial rubber-banding where AI startlists mirrored the player's squad rating, making strategic calendar management and competition multipliers (`1x`–`4x`) emerge naturally from real AI roster decisions and fatigue state.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Season Start & Leader Tagging**: When a Season campaign is created or loaded, each AI team's roster is analyzed once to tag up to two `TDF Leaders` (top 1–2 by `baseCP`/climbing score who have a Climber or All-Rounder phenotype), up to two `Classics Leaders` (top 1–2 by combined `baseSprintPower + baseWPrimeMax`/puncheur score, with dual tags permitted), and `Support / Depth` for remaining riders.
  2. **Pre-Event Squad Selection & Live Field Preview**: In the Season Squad Selection modal and Season Hub calendar cards, legacy `"Rival Match"` / `"GT Top 5"` badges are replaced with clear **Tier 1 Priority (`★ TIER 1 · MONUMENT` / `★ TIER 1 · GRAND TOUR`)** and **Tier 2 Points (`⚡ TIER 2 · AI ROTATION`)** indicators. The live Top-10 Average Rating and `1x`–`4x` points multiplier badge reflect the actual 17 AI squads selected by the lookahead scheduler for that event's route profile and current division fatigue map (completely independent of which 5 riders the player toggles).
  3. **In-Race & Post-Event Physiology Settlement**: All 85 AI riders who race enter each Classic or Stage with their effective fatigued stats (`CP`, `W'`, `Sprint`, and `startingGlycogenPct`), accumulate `stageLoad` at the finish line, and trigger `-20` (skipped Classic/Monument), `-45` (skipped 5-stage race), or reset-to-`0` (skipped 10-stage Grand Tour) recovery for every AI rider who was rested off the startlist.
- **Visual Identity & Theme**:
  - Preserves the existing arcade-tactical dark slate palette (`#121824` surface, `#1A2234` cards, `#00E5FF` cyan accents, `#FFD700` gold Tier 1 badges, and emerald/amber/orange/rose fatigue bands).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Deterministic, Player-Independent AI Startlists**
  - *Chosen Approach*: AI team 5-rider selections depend solely on the Season calendar, the current event's route/stage profile, and `seasonSave.fatiguedRiderIds`.
  - *Why*: Previously, swapping a player rider in `SeasonSquadSelectModal` under `rival-match` caused AI teams to reshuffle their rosters to match the player's slot ratings. Making AI selection independent ensures the competition multiplier (`1x`–`4x`) is stable and authentic.
- **Decision 2: Two-Event Calendar Lookahead with Cumulative Skip Recovery**
  - *Chosen Approach*: On any Tier 2 event (`classic` or 5-stage `stage-race`), the scheduler inspects the next 1–2 calendar events (`eventIndex + 1` and `eventIndex + 2`). If a matching Tier 1 target (`monument` for a `Classics Leader`, `grand-tour` for a `TDF Leader`) lies within that window, it projects arrival fatigue as `Math.max(0, currentFatigue + expectedLoad - guaranteedRecovery)` where `expectedLoad` is `+15` (Classic) or `+40` (5-stage race) and `guaranteedRecovery` sums skip recoveries of any intermediate events between today and the Tier 1 target (`-20` per Classic, `-45` per 5-stage race).
  - *Why*: Accurately models multi-event rest windows (for example, racing Classic 1 at `eventIndex = 1` still allows a Classics Leader to skip Classic 2 at `eventIndex = 2` for `-20` recovery before Monument 1 at `eventIndex = 3`, whereas racing Classic 2 directly before Monument 1 offers `0` intermediate skip recovery).
- **Decision 3: Course-Profile-Weighted `courseFitRating`**
  - *Chosen Approach*: Analyze the current Classic route or Stage Race aggregate route profile (`flat`, `rolling`, `hilly`, `mountain`) and weight each rider's base physiological metrics (`baseCP`, `W/kg`, `baseWPrimeMax`, `baseSprintPower`, and phenotype affinities) onto a normalized `0–100` scale matched to overall rider rating scale, so `selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk` seamlessly balances terrain specialization against freshness (`1 - (fatigue / 100) * 0.25`) and the `fatigue > 40` rotation penalty (`(fatigue - 40) * 0.5`).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Decision Flow Diagram

```
┌────────────────────────────────────────────────────────────────────────────┐
│                   SeasonSaveData (26-Day Campaign State)                   │
│  • calendar[0..8]: Tier 1 (Monument, Grand Tour) vs Tier 2 (Classic, 5-Stg)│
│  • fatiguedRiderIds: Record<riderId, { fatigue: 0..100, startingGlycogen }>│
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│            1. AI Team Role Tagging (Per Team at Season Start)              │
│  • TDF Leaders (top 1-2 by baseCP/Wkg WITH Climber or All-Rounder tag)     │
│  • Classics Leaders (top 1-2 by baseSprintPower + baseWPrimeMax/puncheur)  │
│    * Dual tags allowed for versatile superstars (e.g. Pogačar, Kopecky)    │
│  • Support / Depth (all remaining team riders)                             │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│         2. Lookahead Fatigue Gate (Evaluated on Tier 2 Events Only)        │
│  • Inspect upcoming events at eventIndex + 1 and eventIndex + 2            │
│  • Match Tier 1 Monument -> Classics Leader | Tier 1 TDF -> TDF Leader     │
│  • expectedLoad = +15 (Classic) | +40 (5-Stage Race)                       │
│  • guaranteedRecovery = sum of skip recoveries for events between today    │
│    and the Tier 1 target (-20 per Classic, -45 per 5-Stage Race)           │
│  • projectedArrivalFatigue = max(0, currentFatigue + expectedLoad - recov) │
│  • Gate: if projectedArrivalFatigue > 20 -> mark RESTED                    │
│  • Fallback: if eligible < 5, pull back rested riders with lowest          │
│    projectedArrivalFatigue until 5 eligible riders are available           │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│          3. Expected Value Scoring & Top-5 Squad Selection                 │
│  • courseFitRating: terrain-weighted score (Flat/Sprint, Hilly/Puncheur,   │
│    Mountain/GC) from baseCP, W/kg, baseWPrimeMax, baseSprintPower & traits │
│  • effectiveFreshness = 1 - (fatigue / 100) * 0.25                         │
│  • fatigueRisk = fatigue > 40 ? (fatigue - 40) * 0.5 : 0                   │
│  • selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk   │
│  • Select top 5 riders -> assign team leader roles & apply Season fatigue  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State Rules

1. **Event Tier Classification**:
   - `Tier 1`: `slotType === 'monument' || slotType === 'grand-tour'`
   - `Tier 2`: `slotType === 'classic' || slotType === 'stage-race'`
2. **AI Rider Role Tagging**:
   - **Climbing / GC Score**: Combines `baseCP`, climbing `W/kg` (`baseCP / weightKg`), and climbing/GC phenotype affinity. The top 1–2 riders on a team receive the `tdf-leader` tag **only** if their phenotype includes `Climber` or `All-Rounder`.
   - **Classics / Puncheur Score**: Combines `baseSprintPower`, `baseWPrimeMax`, 5-minute power compound score, and Classics/Puncheur/Sprinter phenotype affinity. The top 1–2 riders on each team receive the `classics-leader` tag.
   - Riders may hold both tags (`isTdfLeader && isClassicsLeader`); all other riders on the team are tagged `support`.
3. **Course Fit Rating (`courseFitRating`)**:
   - Evaluates the target event's route (for a one-day Classic/Monument) or aggregate stage routes (for a Stage Race/Grand Tour) into terrain weights (`flatSprintWeight`, `puncheurClassicsWeight`, `mountainGcWeight`) and computes a `0–100` course fit score from the rider's unmodified base stats (`baseCP`, `baseWPrimeMax`, `baseSprintPower`, `weightKg`, and phenotype).
4. **Full AI Fatigue Tracking & Post-Race Settlement**:
   - All 18 teams (player squad + 17 AI squads = 90 riders) have pre-race effective physiology applied at the start of every Classic and every Stage Race stage.
   - On completion of any Classic or Stage Race stage, `evaluateNextDayFatigueMap` updates `fatiguedRiderIds` for every AI rider in the division—applying `stageLoad` and overnight recovery/glycogen penalty to the 85 AI participants and skip recovery (`-20`, `-45`, or reset to `0`) to all rested AI riders off the startlist.
