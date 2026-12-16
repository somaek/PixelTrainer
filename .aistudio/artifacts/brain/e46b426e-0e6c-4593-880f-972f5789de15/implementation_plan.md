# Unblocked Sprint Trains & Late-Attack Pack Response

Sprint trains will automatically claim open outer road gutters first, actively steer around slower peloton traffic with softer non-clipping yielding, and trigger realistic rival train and domestique chases whenever attackers jump off the front inside the final 5 km.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All three product choices below were confirmed during our alignment step and shape this plan directly.

- **Confirmed Decision 1 — Natural Traffic Clearing (No Ghosting):** Use open gutters, active obstacle avoidance for the train's front rider, and softer peloton yielding while keeping the bike Hard Core collision boundary intact so bikes never clip through one another.
- **Confirmed Decision 2 — Gutter-First Train Alignment:** Newly formed sprint trains always claim an open **Far Left** or **Far Right** gutter corridor first, only falling back to inner lanes if both outer gutters are already taken by other trains.
- **Confirmed Decision 3 — Pack Response to Late Attacks:** When attackers jump off the front inside the final 5 km, rival sprint trains and fresh sprint-team domestiques ramp their pace to reel the move back in while keeping the player's own train under manual **Form Train / Full Gas** control.

---

## 1. Overview & Core Concept

- **What It Does:** Eliminates sprint train gridlock in dense pelotons by moving train formation out of the congested center pack into the open 20% road gutters, giving the train's front rider proactive go-around steering and corridor yielding, and making rival sprint squads actively chase down late flyers instead of watching them ride away.
- **Target Experience:** Inside the final 5 km of a sprint stage, clicking **Form Train** cleanly sweeps your squad into an open outer gutter and smoothly glides to the front without stalling behind cruising riders, while late breakaway attacks trigger realistic, high-speed WorldTour peloton pursuit.
- **Key Value:** Restores tactical flow in the finale—positioning and timing **Full Gas** matter again, bikes remain physically solid without clipping, and bunch sprints actually come together as rival teams defend their sprinters.

---

## 2. User Experience & Motion Behavior

### Key Race Flows

1. **Forming a Train in Traffic (5 km – 1 km to go)**
   - You click **Form Train** while riding mid-pack.
   - Instead of claiming a congested center lane, your squad claims the nearest open **Far Left** or **Far Right** gutter corridor.
   - Cruising peloton riders immediately ahead of your approaching train subtly drift inward toward the 60% pack band, parting space along the gutter without snapping laterally.
   - If a slower rider still sits directly in your train's path, your front lead-out rider scans ahead early, smoothly arcs around them, and trailing teammates follow that wheel cleanly—preventing the Blocked Power Governor from clamping the entire train to cruising speed.

2. **Late Attacks Inside the Final 5 km**
   - A rider launches a late flyer off the front of the pack.
   - Rival sprint trains already aligning (and fresh sprint-team domestiques in the front group) detect the live threat within seconds and ramp their tempo to pull the attacker back before the final kilometer.
   - Your own train still respects your **Form Train / Full Gas** pacing commands, so you decide whether to let rival teams burn their domestiques chasing or hit **Full Gas** early yourself.

### Visual & Motion Polish

- **Zero Clipping, Smooth Shoulder-Rubbing:** The Hard Core frame/handlebar boundary stays solid at all times, while the Soft Buffer loosens slightly during train formation so shoulder-to-shoulder passing looks fluid and natural.
- **Corner-Aware Gutter Passing:** Existing 30–50 m corner curvature lookahead and apex clamping remain intact so trains never trap themselves on a closing inside curb through bends.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Gutter-First Virtual Lane Priority**
  - *Chosen Approach:* Rank outer gutter corridors (**Far Left**, **Far Right**) strictly ahead of inner corridors (**Center-Left**, **Center-Right**) whenever a train claims a lane, choosing whichever open gutter is closer to the squad's current side of the road.
  - *Why:* Because cruising and drafting peloton riders already compress into the central 60% pack envelope, placing the first two trains in the outer 20% gutters immediately avoids 80%+ of pack congestion.
  - *Alternatives Considered:* Keeping closest-lane-first selection (leaves mid-pack trains trying to plow straight through the densest part of the bunch).

- **Decision 2 — Front-Puller Traffic Avoidance + Early Peloton Yielding (vs. Ghosting)**
  - *Chosen Approach:* Combine three realistic mechanics: (a) early forward obstacle scanning for the train's front rider to steer smoothly around slower traffic, (b) gentle early inward yielding by cruising peloton riders directly ahead of an approaching train, and (c) narrowing the Blocked Power Governor's lateral trigger down to Hard Core width when a train rider is actively filtering past traffic.
  - *Why:* Solves gridlock completely while preserving authentic peloton physicality—riders brush shoulders and part cleanly rather than phasing through frames.
  - *Alternatives Considered:* Disabling collision during formation (breaks visual realism and makes bikes overlap unnaturally).

- **Decision 3 — Rival Train & Domestique Late-Attack Chase Escalation**
  - *Chosen Approach:* Detect active late attackers (`10 m – 180 m` ahead or surging off the front inside the final 5 km) and allow rival AI sprint trains (and fresh non-train sprint domestiques) to temporarily escalate pulling pace to `108–124% CP` (or enter `PULLING` early inside 3.5 km) until the attacker is reeled within catch range.
  - *Why:* Previously, rival sprint squads entering passive `ALIGNING` mode stopped chasing attackers, letting solo flyers ride away uncontested. Giving rival trains a real chase reflex keeps bunch sprints honest without stealing control from the player's own train.
  - *Alternatives Considered:* Auto-triggering **Full Gas** on the player's train (takes tactical control away from the player and risks draining their lead-out early).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### System Flow Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                         FINAL 5 KM PELOTON TICK                            │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │
        ┌───────────────────────────┴───────────────────────────┐
        ▼                                                       ▼
┌───────────────────────────────────────┐   ┌───────────────────────────────────────┐
│        Sprint Train Coordinator       │   │     3D Pack Solver & Power Governor   │
│                                       │   │                                       │
│ • Gutter-First Lane Claimer           │   │ • Front-Puller (slot 0) 5.5m Obstacle │
│   [Far Left / Far Right] -> [Inner]   │   │   Scan & Smooth Go-Around Arc         │
│                                       │   │                                       │
│ • Late-Attack Threat Detector         │   │ • Early Peloton Yield Force           │
│   Scans 10–180m ahead of pack         │   │   Cruising riders ahead of active     │
│                                       │   │   train drift gently toward 60% band  │
│ • Rival Train Chase Escalation        │   │                                       │
│   Rival ALIGNING trains ramp 108–124% │   │ • Solid Hard Core + Softer Formation  │
│   CP (or early PULLING <= 3.5km)      │   │   Buffer & Narrowed Filter Hitbox     │
└───────────────────┬───────────────────┘   └───────────────────┬───────────────────┘
                    │                                           │
                    └─────────────────────┬─────────────────────┘
                                          ▼
                   ┌──────────────────────────────────────────────┐
                   │   Non-Train Sprint Domestique Chase Fallback │
                   │   Fresh sprint-team helpers inside 5 km ramp │
                   │   110–125% CP when late flyer opens > 10m    │
                   └──────────────────────────────────────────────┘
```

### State & Interaction Mapping

- **Virtual Lane Allocation:** Outer gutter indices are evaluated first; the closest unclaimed outer gutter is assigned (with player squads still able to reclaim a lane if all corridors are full).
- **Train Spatial Flow:**
  - `slot 0` checks for slower non-train blockers up to `5.5 m` ahead within its lane corridor and blends smoothly onto a clear passing offset while respecting 30–50 m corner curvature lookahead.
  - Trailing slots (`slot > 0`) continue locking onto `slot - 1`'s live wheel so the whole train snakes smoothly around traffic in unison.
  - Cruising non-train riders within `4.5 m` directly ahead of an active train receive a gentle lateral yield nudge away from the gutter edge into the central 60% pack band.
  - During active formation/filtering, the Soft Buffer eases slightly and the Blocked Power Governor uses the tighter Hard Core lateral width so shoulder-rubbing never stalls the train, while Hard Core non-overlap prevents any bike clipping.
- **Late-Attack Pursuit State:**
  - Each tick inside the final 5 km (on non-summit finishes), the coordinator computes the highest-priority off-front attacker threat (`gapMeters`, `attackerSpeed`).
  - Rival AI trains in `ALIGNING` smoothly boost their `slot 0` chase wattage (or transition to `PULLING` inside 3.5 km) until the gap closes below `8 m`.
  - Non-train AI sprint domestiques in the front group receive a matching late-flyer chase override so attackers are consistently hunted down before the final sprint.
- **Verification Strategy:** Add closed-loop regression tests covering (1) a mid-pack player train claiming an outer gutter and passing dense peloton traffic cleanly without power-governor stalls or frame overlap, and (2) rival trains and domestiques actively accelerating to reel in a late attacker jumping off the front inside the final 4 km.
