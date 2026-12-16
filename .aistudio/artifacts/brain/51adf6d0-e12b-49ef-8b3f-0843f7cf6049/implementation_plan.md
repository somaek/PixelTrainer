# 3D Spinning Cranks, UCI Jersey Graphics & Minimal Rider HUD

This update connects every rider's cycling shoes to synchronized spinning crank arms, brings authentic UCI race identity directly onto each 3D jersey (team name across the shoulders, rider surname across the mid-back, and twin pinned UCI race bibs on the lower pockets), and fixes the high-floating name cards by moving to tight, minimal HUD tags synced with team-prefix UCI bib numbers everywhere in the race interface.

## User Review & Critical Decisions

> [!IMPORTANT]
> The plan below incorporates all three design preferences you confirmed:
> - **Rider Name Placement**: Rider surnames are printed directly on the back of each 3D jersey, keeping floating 3D HUD tags minimal and strictly anchored close to helmets.
> - **3D Jersey Back Layout**: Team name across the upper shoulders, rider surname across the mid-back, and twin side-by-side UCI pinned race bib plates on the lower back pockets.
> - **UCI Bib Numbering Sync**: Team-prefix UCI bib numbers (e.g., `11–18`, `21–28`, ..., `101–108`) are assigned deterministically per team and synced across 3D jerseys, minimal floating tags, squad cards, standings, and race briefings.

- **Default Bib Numbering Convention**: Teams receive sequential numeric prefixes (`1`, `2`, `3`, ..., `20+`) with the player's squad assigned prefix `1` (`11–19`), and each team's riders ordered by tactical role and rating so the team leader wears `X1` and domestiques wear `X2–X8`. Even in Classics or Rivals modes, riders from the same pro team share the same prefix.
- **Crank Design**: Sleek, faceted left and right crank arms (180° opposed) with compact axle stubs meeting the shoe cleats—no bulky pedals, matching your preference.

---

## 1. Overview & Core Concept

- **What It Does**:
  1. **Synchronized 3D Crankset**: Every bike in the peloton gains sculpted, rotating left and right crank arms bolted to the bottom bracket that spin in lockstep with each rider's cadence, coasting/super-tuck pauses, and out-of-the-saddle bike rock so feet visually drive the drivetrain at every pedal angle.
  2. **Pro UCI Jersey Identity**: Every 3D rider wears a high-contrast back print featuring their team name on the shoulders, their surname across the middle back, and twin white paper UCI race bibs pinned to the lower pockets.
  3. **Minimal, Grounded Rider Tags**: Fixes the vertical anchor bug that made tags drift into the sky and trims floating tags down to high-signal riders only (player, teammates, classification leaders, and riders actively pulling, attacking, sprinting, or bonking), all displaying matching UCI bib numbers.
  4. **Race-Wide UCI Bib Consistency**: Every squad card, race standings table, briefing screen, and minimal tag displays the exact same team-prefix UCI bib number pinned to that rider's jersey.
- **Target Audience**: Players racing in 3D Chase, First-Person, and Helicopter cameras who want immediate wheel-to-wheel immersion and natural peloton readability without a wall of floating UI boxes blocking the road and sky.
- **Key Value**: Transforms the peloton from generic colored silhouettes under floating labels into an authentic pro broadcast peloton where you can literally read the jersey and race number on the wheel directly in front of you.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Race Start & Neutralized Rollout**: Every squad rolls out with coordinated UCI team-prefix bibs (`11–15`, `21–25`, etc.). Looking up the peloton from behind, you immediately see team names across shoulders, rider surnames across mid-backs, and twin white pocket bibs—while the sky stays clean and unobstructed.
2. **Drafting Wheel-to-Wheel in 3D**: While sitting in a rider's draft in Chase or First-Person view, you watch their sculpted cranks spin smoothly underneath their cycling shoes as their legs pump, and you read their surname and UCI bib right off their jersey back without needing a floating label over every pack rider.
3. **Tactical Attacks & Squad Spotting**: When a rider launches an attack, leads out a sprint, pulls on the front, or wears a classification leader jersey—or whenever a teammate is nearby—a crisp, compact tag appears tucked tightly just above their helmet crown (never floating half a meter above them), showing their UCI bib number, surname, and live status badge.
4. **Checking Squad & Standings**: Opening the Squad panel, Rider Drawer standings, or Team Briefing shows the exact same UCI bib numbers (`#11`, `#24`, `#102`) that appear on riders' backs in the 3D world.

### Visual Identity & Theme
- **Aesthetic Direction**: Retains the crisp, flat-shaded low-poly GameCube/Zwift-inspired broadcast look.
- **3D Crankset Finish**: Matte dark-carbon sculpted tapered arms with subtle machined alloy spindle highlights matching the bike frame's flat-shaded aesthetic (`flatShading: true`), flaring cleanly outward from the bottom bracket to meet each cycling shoe's cleat zone.
- **3D Jersey Typography & Contrast**:
  - *Upper Shoulders*: Bold uppercase condensed team name / pro short name with automatic luminance-aware ink selection (crisp white on dark jerseys, deep charcoal on bright yellow/white jerseys, plus a subtle micro-outline for legibility across striped kits).
  - *Mid-Back*: Clean uppercase/title-case rider surname sized for clear readability from typical 2m–15m drafting distance.
  - *Lower Pockets*: Authentic twin white pinned paper bib plates with thin dark trim, tiny corner safety-pin accents, and heavy black UCI numerals (preserving full visibility over the sculpted waist seam with zero Z-fighting).
- **Minimal HUD Tags**: Tight dark-slate broadcast pills (`rgba(15, 23, 42, 0.86)`) anchored right above the actual animated helmet crown, carrying a compact `#bib` prefix beside the surname and capped to at most 6 simultaneous tags so the sky and horizon remain clear.

### Interactive Feedback & Motion
- **Zero-Slip Pedal Sync**: Crank rotation uses the exact same pedal phase and bike-rock transform as the 2-bone leg IK solver, so even during 115 RPM sprints, slow climbing grinds, standing out-of-the-saddle surges, or coasting super-tucks, both shoe cleats stay locked onto the crank tips.
- **Pose-Tracking Tag Anchor**: Floating tag anchors track the rider's actual animated head position rather than a fixed standing height, gliding smoothly down when a rider tucks aero and rising naturally when they stand to climb.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Single Instanced Texture Atlas for All 180+ Unique 3D Jerseys**
  - *Chosen Approach*: Generate one shared procedural canvas texture atlas per race roster (each rider occupying a crisp dedicated tile with transparent background outside the text and bib plates) and render a single sculpted back-patch `InstancedMesh` using a per-instance UV-offset attribute injected into the existing Lambert lighting pipeline.
  - *Why*: Keeps 100% `InstancedMesh` architecture, adds only **1 draw call** for all riders regardless of peloton size, retains full directional sunlight and fog shading, and performs **zero per-frame allocations or canvas redraws**.
  - *Alternatives Considered*: Creating 180 separate materials or per-rider `THREE.Group` meshes was rejected because it would multiply draw calls by ~10x and hurt 60fps performance in large pelotons.

- **Decision 2: Twin Cranks Merged as One 180°-Opposed Bike-Space Assembly**
  - *Chosen Approach*: Build both left and right crank arms and the bottom-bracket spindle as one unified geometry centered at the bottom bracket, rotated each frame around the lateral axle by the rider's exact pedal phase and parented to the bike's rocked transform.
  - *Why*: Guarantees exact 180° opposition, locks automatically to bike rock during standing climbs/sprints, costs only **1 `InstancedMesh` draw call** across the entire peloton, and cleanly hides in first-person view alongside the rest of the active rider's bike.
  - *Alternatives Considered*: Separate per-leg crank instances doubled matrix writes without visual benefit since road bike cranks are rigidly coupled 180° apart.

- **Decision 3: Single-Source-of-Truth UCI Bib Assignment**
  - *Chosen Approach*: Run a deterministic UCI bib assignment pass when constructing every race roster (grouping by team—or nation in World Championships—and numbering leaders `X1` followed by teammates `X2–X9`) so `rider.bib` itself holds the true UCI number everywhere.
  - *Why*: Eliminates any risk of mismatched numbers between 3D jerseys, floating tags, standings tables, and squad cards.
  - *Alternatives Considered*: Computing a display-only bib inside the 3D renderer was rejected because it would desync from the standings drawer and squad HUD.

- **Decision 4: High-Signal Minimal Floating Tags**
  - *Chosen Approach*: Fix the head anchor to the actual helmet crown (`headCenter + 0.19m`), cap visible tags to 6, shorten the rival tag fade range, and only display floating tags for the active rider, teammates, classification jersey wearers, and riders with active tactical states (`PULLING`, `ATTACK`, `SPRINT`, `BONK`).
  - *Why*: Ordinary pack riders are now readable directly off their 3D jerseys, eliminating sky clutter while keeping tactical race cues unmistakable.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    RACE ROSTER & UCI BIB ASSIGNMENT                     │
│  Groups riders by Team (or Nation in Worlds) -> assigns X1..X9 bibs     │
│  Single source of truth on RiderState.bib & StageRace standings         │
└──────────────┬───────────────────────────┬──────────────────────────────┘
               │                           │
               ▼                           ▼
┌──────────────────────────────┐  ┌───────────────────────────────────────┐
│     3D PELOTON RENDERER      │  │          2D / REACT RACE HUD          │
│  (100% InstancedMesh, 0 GC)  │  │                                       │
│                              │  │  ┌─────────────────────────────────┐  │
│  ┌────────────────────────┐  │  │  │ Minimal 3D Canvas Tag Overlay   │  │
│  │ Crankset InstancedMesh │  │  │  │ • Tight helmet-crown anchor     │  │
│  │ • BB pivot + bike rock │  │  │  │ • Player, Teammates & Key Ops   │  │
│  │ • Rotates by pedalPhase│  │  │  │ • Prefixed with UCI #bib        │  │
│  └────────────────────────┘  │  │  └─────────────────────────────────┘  │
│                              │  │                                       │
│  ┌────────────────────────┐  │  │  ┌─────────────────────────────────┐  │
│  │ Jersey Back Decal Mesh │  │  │  │ Squad Sidebar & Standings Tabs  │  │
│  │ • Hugs torso back arc  │  │  │  │ • Synced UCI #bib badges        │  │
│  │ • Shared Roster Atlas  │  │  │  │ • Distinct from live P-rank     │  │
│  │ • Instanced UV offset  │  │  │  └─────────────────────────────────┘  │
│  └────────────────────────┘  │  └───────────────────────────────────────┘
└──────────────┬───────────────┘
               │
               ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                   PROCEDURAL JERSEY BACK TEXTURE ATLAS                  │
│  Built once per roster signature (2048×2048 grid, 128×128 per rider)    │
│  Tile layout: [Team Short Name] / [Rider Surname] / [Bib L] [Bib R]     │
│  Luminance-adaptive text contrast + headless-test safety guard          │
└─────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State
- **UCI Bib Number (`bib`)**: Positive integer encoding `teamPrefix * 10 + riderSlot` (e.g., `11`, `12`, `21`, `104`). Stored directly on each rider state and carried automatically into stage race standings and results.
- **Team Short Display Label**: Deterministic concise team sponsor display label (e.g., `VISMA`, `UAE`, `ALPECIN`, `INEOS`, `SOUDAL`, `LIDL-TREK`, `RED BULL`, `EF`, etc., with clean fallback abbreviations for custom or national teams) sized to stay bold and crisp across 3D shoulders.
- **Roster Atlas Signature**: Lightweight string key summarizing active rider IDs, UCI bibs, team labels, and jersey colors; the canvas texture atlas only re-renders when this signature changes (race start, mode switch, or jersey swap), keeping per-frame render cost at zero.
- **Per-Instance Atlas UV Attribute**: `InstancedBufferAttribute` storing each visible rider's normalized `(uOffset, vOffset)` into the shared atlas, updated in-place inside the peloton update loop with zero heap allocations.

### Interactive Component & State Mapping
- **Roster Initialization & Mode Switching**: Every race mode (Classic/Rivals, Team Race, Stage Race / Grand Tour, World/National Championships, Group Ride) runs the deterministic UCI bib allocator before starting, ensuring unique, role-sorted team-prefix bibs everywhere.
- **3D Peloton Frame Loop**:
  - Computes `cranksetMesh` matrix from the bike's rocked world transform translated to the bottom bracket and rotated around the lateral X-axis by `effectivePedalPhase`; scales to zero when hiding the active first-person rider.
  - Updates `jerseyBackMesh` using the exact torso world matrix and writes the rider's precomputed atlas `(uOffset, vOffset)` into the instanced buffer attribute.
  - Computes each rider's 3D tag anchor directly from their animated `headCenter + (0, 0.19, 0)` in world space instead of a static height.
- **Minimal 3D Overlay Pass**: Filters candidates to primary/selected rider, teammates, classification jersey wearers, and riders with active tactical statuses (`PULLING`, `ATTACK`, `SPRINT`, `BONK`), caps visible tags cleanly, formats each label with its UCI `#bib`, and draws without high-sky stacking.
- **Squad & Standings UI**: Displays the synchronized UCI `#bib` alongside live race rank in squad cards and maintains automatic consistency across standings drawers and team briefings.
- **Lifecycle & Verification**: Disposes the crankset geometry/material, jersey back geometry/material, and procedural atlas texture cleanly on renderer teardown; covered by unit tests for UCI bib allocation rules, crank/jersey geometry bounds & UV validity, and minimal HUD tag filtering & anchor placement.
