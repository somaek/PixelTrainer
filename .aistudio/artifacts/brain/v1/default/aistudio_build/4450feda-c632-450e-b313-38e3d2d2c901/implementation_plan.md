# Stronger Flat Peloton Chases Against Early Solo Breakaways

Reworks peloton chase escalation, early-jump pace control, team/domestique commitment, and flat-stage pull wattage so solo riders who attack from the gun are reliably reeled in on flat and rolling stages while keeping climb breakaway balance unchanged.

## User Review & Critical Decisions

> [!IMPORTANT] All key design directions were confirmed in Phase 1 clarification. No breaking UI or control changes are introduced.

- **Confirmed Problem Scope**: Solo attackers launching right at the jump are still surviving to the finish.
- **Confirmed Bottlenecks to Fix**: Chase pace is not fast enough, urgent chases trigger too late in the stage, and too few teams or domestiques commit to the pull.
- **Confirmed Terrain Balance**: Boost flat (and mild rolling) chases decisively while preserving the existing breakaway vs. peloton balance on hilly and mountain climbs.

## 1. Overview & Core Concept

- **What It Does**: Eliminates the early-stage slowdown that lets solo jumpers build an unassailable lead in the opening kilometers, triggers `URGENT` and `FULL_GAS` chases significantly earlier on flat/rolling stages (especially against solo or opening gaps), drafts deeper multi-team domestique rotations, and raises flat-stage chase pace and relay continuity without altering solo rider fatigue or climbing stage dynamics.
- **Target Audience / Persona**: Players racing Team, Stage, and Season stages who expect realistic WorldTour sprint/flat peloton control against early solo flyers alongside authentic mountain breakaway survival.
- **Key Value**: Early solo attackers no longer coast to free wins on flat stages; the peloton behaves like an organized sprinter/GC coalition from early-mid stage through the 3–5 km catch window.

## 2. User Experience & Visual Design

- **Key Race Flow (What the Player Sees)**:
  1. **Early Jump (0–35% of Flat Stage)**: When a solo rider jumps from the gun, the peloton holds crisp ~93–95% CP control tempo instead of dropping down to a single 84% CP cruiser, keeping the opening gap tightly capped.
  2. **Earlier Escalation**: As soon as a solo or flat breakaway opens past a tight terrain-aware leash or pulls away steadily, Race Radio announces the coalition ramp-up much earlier in the stage—even outside 30 km to go.
  3. **Deep Multi-Team Relay**: Up to 5–6 rival squads commit 2–3 domestiques each (taking brisk 30–40s relay turns rather than 90s exhaustion stints), keeping fresh high-wattage pullers directly on the nose without mid-pack traffic stalls.
  4. **Climb Preservation**: On hilly and mountain stages, existing thresholds, leashes, and pull wattage bands remain intact so breakaway climbers can still fight for mountain stages.
- **HUD & Radio Continuity**: Existing Race Radio chase escalation alerts and paceline pull HUD meters reflect the earlier `URGENT` / `FULL_GAS` transitions and rotating front teams automatically; no extra clutter is added.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Eliminate the Early-Break Slowdown & Tighten Solo Early Exemption**
  - *Chosen Approach*: Keep early breakaway monitoring at normal peloton control pace (~93–95% CP on flat/rolling instead of 84% CP) and expire early "ignorable break" status quickly when a solo rider reaches ~22s on flat stages or grows the gap.
  - *Why*: Dropping from 6 pacers at ~95% CP to 1 pacer at 84% CP the moment a rider jumped at km 2–3 was the #1 reason solo flyers built huge early cushions.
  - *Alternatives Considered*: Nerfing solo rider W' or power directly—rejected to preserve fair physics and previously confirmed peloton-only balancing.

- **Decision 2: Terrain-Split Chase Escalation & Flat-Stage Wattage Boost**
  - *Chosen Approach*: Separate `flat` (and mild `rolling`) chase state thresholds, close-rate targets, and CP bands from `hilly` / `mountain` stages—starting `URGENT` / `FULL_GAS` earlier on flat roads, raising flat chase pull bands (up to ~125–128% CP in `FULL_GAS` vs. solo), and relaxing the trailing pack cohesion throttle during active flat chases.
  - *Why*: Domestiques often have lower CP than top solo rouleurs; higher flat pull ceilings and less conservative pack-gap throttling ensure the peloton train speed comfortably beats a lone rider without affecting mountain climbs.
  - *Alternatives Considered*: Global wattage increase across all terrains—rejected because it would crush legitimate mountain breakaways.

- **Decision 3: Deeper Coalition Drafting & Brisk Front-Train Relay Continuity**
  - *Chosen Approach*: Draft deeper domestique rotations on flat chases (up to 3 domestiques per coalition team in `FULL_GAS`, rotating protector domestiques when spares exist, and auto-enrolling user-team AI domestiques during committed chases if the player has not overridden Team Orders), use crisp 30–40s relay turns on flat chases, and prioritize fresh replacements already near the front train so the nose never stalls at passive cruise watts waiting for a rider from 40m back.
  - *Why*: 90-second death-march turns drain W' too deeply, and picking a fresh replacement from deep in the pack causes temporary stalls while they burn W' fighting through traffic.
  - *Alternatives Considered*: Removing W' limits on AI pacers—rejected to keep physiological realism intact.

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         Flat / Rolling Chase Loop                         │
└───────────────────────────────────────────────────────────────────────────┘
       │
       ▼
┌──────────────────────────────┐     ┌──────────────────────────────────────┐
│ Early-Jump Gate & Threat     │     │ Terrain-Aware Chase State Machine    │
│ • No 84% CP slowdown on flat │────▶│ • Earlier URGENT/FULL_GAS > 30 km    │
│ • Solo > ~22s exits calm mode│     │ • Stronger solo/opening trend bias   │
└──────────────────────────────┘     │ • Hilly & Mountain thresholds kept   │
                                     └──────────────────┬───────────────────┘
                                                        │
                                                        ▼
┌──────────────────────────────┐     ┌──────────────────────────────────────┐
│ Front-Train Relay Controller │     │ Deep Coalition Selection             │
│ • 30–40s flat relay turns    │◀────│ • 3–6 teams, 2–3 doms/team on flat   │
│ • Pick fresh pacer near nose │     │ • Rotate spare protectors in URGENT  │
│ • Closed-loop flat CP boost  │     │ • User-team auto-coalition if unset  │
│ • Relaxed pack-gap throttle  │     └──────────────────────────────────────┘
└──────────────────────────────┘
```

- **State & Logic Flow**:
  - **Early Breakaway Control & Threat Evaluation**: Adjusts early-window cutoff, solo gap threshold, and early control pull ratio by stage terrain (`flat` / `rolling` vs. `hilly` / `mountain`).
  - **Chase State Machine**: Computes terrain-weighted demand and solo/trend pressure so flat stages enter `URGENT` and `FULL_GAS` early enough to reel back full-stage solo moves into the 3–5 km catch zone.
  - **Coalition & Pacer Selection**: Scales team count, per-team domestique slots, protector sharing, and user-team auto-coalition participation when no explicit Team Order blocks it.
  - **Paceline Relay & Closed-Loop Pull Output**: Shortens flat peloton chase rotation duration, prefers nearby fresh queued tractors on handoff, and applies terrain-aware close rates, CP ceilings, and relaxed cohesion triggers in front-pull wattage calculation.
- **Verification Strategy**: Validate with a full km-0-to-finish flat solo-from-the-jump race simulation test (verifying solo attackers jumping right after rollout are caught before 3 km to go), alongside existing climb/peloton/formation test suites and full build verification.
