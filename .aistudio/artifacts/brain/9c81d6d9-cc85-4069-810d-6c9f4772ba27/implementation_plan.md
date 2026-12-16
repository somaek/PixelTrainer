# Compact Team Orders HUD & 3-Second Player Attack Announcement Gate

Eliminate team-order label truncation on the in-race command dock through adaptive single-row scaling and emoji-based inactive buttons, and prevent brief power spikes from triggering player attack radio announcements unless sustained for at least 3 seconds.

## User Review & Critical Decisions

> [!IMPORTANT]
> The decisions below were confirmed during clarification and anchor this implementation. Please review and approve to proceed, or request any adjustments.

- **Confirmed Decision 1 — Active & Inactive Team Order Format**: The currently selected team order displays its shortcut number, emoji, and full title (`[1] 🚲 Pace`, `[2] 😴 Sit In`, `[3] 🔥 Lead Out`, `[4] ⚔️ Break`). The three unselected orders stay compact with only their shortcut number and emoji (`[1] 🚲`, `[2] 😴`, `[3] 🔥`, `[4] ⚔️`).
- **Confirmed Decision 2 — Single-Row Adaptive Scaling & Slight Widening**: Keep Team Orders and right-side utility controls (`Sit In %`, `Rotate Off`, `LAP`, `Yell`, `Focus`) on one horizontal row, widen the dock slightly when multiple utility controls appear together, and dynamically scale font size, shortcut badges, and padding so the active order title never truncates.
- **Confirmed Decision 3 — Player-Only 3-Second Attack Announcement Threshold**: Require at least 3.0 continuous seconds in an attacking effort before triggering the player's attack radio announcement and chime (both Smart Trainer and Manual Sim modes). Player surges still set attacking status immediately so surrounding AI riders react right away, and AI rider attack announcements remain unchanged.

---

## 1. Overview & Core Concept

- **What It Does**:
  1. Redesigns the bottom-right in-race Team Orders strip so switching orders immediately expands the active choice with its shortcut number, icon, and full label while collapsing the other three orders to compact number+emoji chips—paired with crowd-aware font/badge scaling so every control stays legible on a single line.
  2. Adds a 3.0-second continuous duration gate in front of player attack radio announcements and chimes so momentary out-of-the-saddle trainer spikes or brief slider bumps don't spam the race radio while preserving instant physical and tactical reactions from the peloton.
- **Target Audience / Persona**: Smart trainer and simulation players issuing live team orders during active breakaways/pacelines where Breakaway Stance, Rotate Off, LAP, and Yell buttons are simultaneously on screen.
- **Key Value**: Players can always tell at a glance which team order is active and recognize all four shortcuts without guessing, and race radio announcements stay meaningful instead of firing on 1-second wattage blips.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **Reading & Switching Team Orders Under Full HUD Crowding**
   - Player enters a breakaway while connected to a smart trainer (`Sit In 99%`, `[O] Rotate Off`, `⏱️ LAP`, and `📣 Yell` are all visible alongside `TEAM`).
   - Instead of all four order buttons collapsing into bare `[1] [2] [3] [4]` squares, the bar cleanly displays:
     `TEAM  [1 🚲] [2 😴] [3 🔥 Lead Out] [4 ⚔️]  |  Sit In 99%  [O Rotate Off]  [⏱️ LAP]  [📣 Yell]`
   - Clicking any order (or pressing `1`–`4`) smoothly promotes that button to the highlighted gold active style with its title, while the previously active button shrinks back to its compact number+emoji chip.
   - Hovering over any compact inactive button still reveals its full descriptive tooltip (shortcut + tactical effect).
2. **Short Power Spikes vs. Sustained Player Attacks**
   - Player briefly stands on the pedals for 1.5 seconds above the attack threshold (`>= 128% CP`), then settles back into tempo:
     - Physical speed/wattage and `targetRole = 'attack'` update immediately, so nearby AI riders still react and follow or mark the acceleration.
     - Because the surge lasted under 3.0 seconds, no attack chime plays and no radio banner is posted.
   - Player commits to a real attack and holds attacking wattage for 3.0+ seconds continuously:
     - At the 3.0-second mark (when cooldown allows), the attack chime plays and the radio posts the surge announcement once for that attack, starting the 20-second cooldown.
     - Holding the attack beyond 20 seconds does not re-trigger duplicate announcements until the player eases off and launches a new sustained 3-second move.

### Visual Identity & Theme

- **Aesthetic Direction**: Preserves Chasse Patate's crisp retro-tactical dark cycling HUD—sharp rectangular borders, high-contrast gold active highlight, zero soft pill shapes, and tabular numeric alignment.
- **Color Palette & Mood**: Matches existing dock tokens (`#121824` dock shell, `#1A2234` inactive button surfaces, `#2C3B59` steel borders, `#FFD700` → `#FF8C00` active gold gradient with `#FFE97F` rim, `#00E5FF` cyan hover and LAP accents).
- **Typography & Hierarchy**: Monospace HUD font (`font-mono font-bold`) with crowd-aware fluid sizing:
  - *Standard crowding (1–2 utility buttons)*: `12px` button text, `10.5px` shortcut badge, normal padding.
  - *Crowded (3 utility buttons)*: `11px` button text, `10px` shortcut badge, tighter horizontal padding.
  - *Maximum crowding (4–5 utility buttons simultaneously)*: `10px` button text, `9.5px` shortcut badge, compact padding and slightly wider dock container (`max-w-[calc(100vw-20px)]`) so everything stays on one clean horizontal line without truncation.
- **Component Styling & Layout**: Replaces the rigid equal-width 4-column grid on Team Orders with a flexible row where the three inactive buttons shrink-wrap their `[# emoji]` content and the active button receives full natural room for `[# emoji Title]`. Training Ride's 5-option pace selector keeps its existing layout untouched.

### Interactive Feedback & Motion

- Instant visual state transition on click or `1`–`4` keyboard shortcut, maintaining existing click feedback and tooltips.
- Full accessibility labels (`aria-label` and `aria-pressed`) on every order button so compact inactive chips remain self-describing.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Flexible Active-Expanded Row vs. Fixed 4-Column Grid**
  - *Chosen Approach*: Use a flex row for the 4 Team Order buttons where inactive buttons take only their natural compact `[# emoji]` width and only the active button shows the title label.
  - *Why*: In an equal-width 4-column grid, even a short active title forces all 4 columns to grow equally, starving the row of space. Letting inactive buttons compact to ~36 px each immediately frees ~110–140 px for the active title and right-side utility controls.
  - *Alternatives Considered*: Abbreviating all four labels to 2–3 letters (e.g., `PC`, `SI`, `LO`, `BR`) is harder to read at a glance than recognizable cycling emojis paired with the full active label.

- **Decision 2 — Separating Immediate Attack Role from Delayed Announcement Gate**
  - *Chosen Approach*: Keep `targetRole = 'attack'` active immediately on the first tick above threshold, while tracking continuous sustained attack duration in a dedicated pure timer helper that gates only the radio announcement and chime at `>= 3.0s`.
  - *Why*: Matches real peloton physics—riders visibly react the moment someone jumps out of the saddle, while race radio only broadcasts a genuine sustained move rather than noisy 1-second power meter spikes.
  - *Alternatives Considered*: Delaying `targetRole = 'attack'` itself for 3 seconds would make AI rivals sluggish to respond to snappy jumps.

- **Decision 3 — Player-Only Gate Scope**
  - *Chosen Approach*: Apply the 3-second sustained gate to player Smart Trainer and Manual Simulation attacks only, leaving AI attacks announcing immediately on launch.
  - *Why*: AI attacks already have deliberate commitment timers and cooldowns and don't suffer from human power-meter noise; keeping AI announcements immediate preserves timely tactical alerts for the player.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                   Bottom-Right In-Race Command Dock                        │
│  Width adapts slightly when 3+ utility buttons are active; single row      │
│  with crowd-aware font & badge scaling (normal -> compact -> tight)        │
│                                                                            │
│  TEAM  [1 🚲] [2 😴] [3 🔥 Lead Out] [4 ⚔️]  │  [Sit In 99%] [O Rot] [LAP] │
│         ▲      ▲      ▲               ▲      │   ▲                         │
│         └──────┴──────┴───────────────┘      │   └─ Utility controls scale │
│         Inactive: # + Emoji (shrink-0)       │      text & padding in sync │
│         Active:   # + Emoji + Title (gold)   │      to prevent clipping    │
└────────────────────────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────────────────────────┐
│                Player Attack Announcement Sustain Gate                     │
│                                                                            │
│  Trainer / Manual Sim Tick (simDt)                                         │
│     │                                                                      │
│     ├─► Power >= Attack Threshold?                                         │
│     │      ├─ YES ─► targetRole = 'attack' IMMEDIATELY (AI reacts now!)    │
│     │      │         sustainedSec += simDt                                 │
│     │      │         if (!announcedInSurge && sustainedSec >= 3.0          │
│     │      │             && attackCooldown <= 0):                          │
│     │      │             -> playAttackChime() + pushSimCommentary()        │
│     │      │             -> announcedInSurge = true, attackCooldown = 20s  │
│     │      │                                                               │
│     │      └─ NO  ─► targetRole = 'pull' | 'draft'                         │
│     │                sustainedSec = 0, announcedInSurge = false            │
└────────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State

- **Team Order Metadata**: Extends each of the four team order definitions (`work`, `sit-in`, `chase`, `break`) with its dedicated emoji (`🚲`, `😴`, `🔥`, `⚔️`) while keeping shortcut (`1`–`4`), label (`Pace`, `Sit In`, `Lead Out`, `Break`), and hover tooltip intact.
- **Dock Compactness Tier**: Derived purely on render from the count of currently visible utility controls (`showBreakawayStanceButton`, `showRotateOff`, `showLap`, `showYell`, `showFocus`), selecting unified padding, badge font size, button font size, and dock width classes without extra React state.
- **Player Attack Sustain State**: Lightweight pure tracker (`sustainedAttackSec: number`, `announcedCurrentAttack: boolean`) stepped by a pure helper function on every player simulation sub-step and reset whenever a race starts, restarts, loads, or transitions out of an attacking effort (or into Group Ride / AI Auto mode).

### Interactive Component & State Mapping

- **In-Race Command Dock**:
  - Team order buttons invoke `onSetTeamOrder(opt.order)` identically to before, visually toggling which button displays `[shortcut + emoji + title]` versus `[shortcut + emoji]`.
  - Utility controls (`Breakaway Stance`, `Rotate Off`, `LAP`, `Yell`, `Focus`) share the same crowd-aware font/padding tier so the entire bar stays balanced and single-row.
- **Simulation Loop — Player Power Handling**:
  - Both Smart Trainer mode and Manual Sim mode call the shared pure attack-announcement sustain helper after assigning `rider.targetRole`.
  - Only when the helper returns `shouldAnnounce: true` (after `>= 3.0s` continuous attacking and `attackCooldown <= 0`) does the loop fire `playAttackChime()`, enqueue the attack radio message, and set `attackCooldown = 20`.

### Key Sequences & Integrations

1. **Short Power Spike (< 3s)**:
   `t=0.0s Power spikes` → `targetRole = 'attack'` (AI reacts) → `t=1.8s Power drops` → `sustainedAttackSec resets to 0` → `Zero chime / Zero radio message`.
2. **Sustained Player Attack (>= 3s)**:
   `t=0.0s Power surges` → `targetRole = 'attack'` (AI reacts) → `t=3.0s Gate opens` → `Chime + Radio announcement fires once` → `Cooldown 20s` → `Holding past 20s does not duplicate announcement` → `Easing off resets gate for next move`.
3. **Verification Plan**:
   - Unit tests for the pure attack sustain gate covering: sub-3s spike suppression, intermittent spikes resetting cleanly, exact 3.0s firing, cooldown enforcement, non-duplication during long (>20s) attacks, and reset on easing off.
   - TypeScript compile + lint verification and visual check of the crowded Team Orders dock across all 4 active orders to confirm zero truncation on a single row.
