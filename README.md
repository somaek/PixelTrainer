# Chasse Patate: World Tour Racing

**Chasse Patate: World Tour Racing** is a WorldTour cycling simulator built on a **Three.js 3D broadcast engine** with real-world DEM mountains, satellite imagery, live daytime weather, and procedural cyclists. Pair a Bluetooth smart trainer (or ride in AI Simulation Mode), pick a Men's or Women's squad, and race GPX classics, cobbles, gravel, multi-stage tours, seasons, or a pro RPG career.

> **Why "Chasse Patate"?** A *chasse patate* ("potato chase") is riding solo in the wind between the breakaway ahead and the peloton behind. Draft, fuel smartly, and use your teammates to stay out of no-man's-land.

## Table of Contents

- [Quick Start: Your First Ride in 60 Seconds](#quick-start-your-first-ride-in-60-seconds)
- [Game Modes & Race Formats](#game-modes--race-formats)
- [Bluetooth Smart Trainer, CP Curve & Virtual Gearing](#bluetooth-smart-trainer-cp-curve--virtual-gearing)
- [3D Broadcast View, Cameras, Weather & Graphics](#3d-broadcast-view-cameras-weather--graphics)
- [In-Race Tactics & Physiology](#in-race-tactics--physiology)
- [Controls & Keyboard Shortcuts](#controls--keyboard-shortcuts)
- [Custom GPX Routes, Stage Races & Rider Database](#custom-gpx-routes-stage-races--rider-database)
- [Race History, Intervals.icu, FIT Export & Cloud Sync](#race-history-intervalsicu-fit-export--cloud-sync)

---

## Quick Start: Your First Ride in 60 Seconds

1. **Choose Division & Settings**: Toggle **Men's Tour** or **Women's Tour** on the Title Screen. Open **Settings** (or the **Pause Menu**) to pick your **Graphics Quality** (**Low**, **Med**, **High**, **Ultra**) and toggles like **Small Screen HUD** or **Auto Brake Feathering**.
2. **Pick a Mode**:
   - **Single Race** — One-day classic or standalone stage.
   - **Stage Race** — Multi-day tour with GC, Sprint, and KOM jerseys.
   - **Season** — 9-event, 18-team WorldTour campaign with points and fatigue.
   - **Career Mode** — 3-slot RPG pro career (Neo-Pro or existing pro takeover).
   - **Training Ride / Chaingang** — Structured non-competitive paceline workouts.
   - **Continue Ride** — Resume a saved event or recover recent `.FIT` backups.
3. **Select Course & Squad**: Choose a route or tour, race format, difficulty, team size (**3–8 riders**, default **4**), and your riders.
4. **Pair & Calibrate**: Open **BLE & CP Curve Lab** to enter your **Critical Power (CP)**, **Max Sprint**, **Weight**, **Height**, and bike gearing—or sync estimates from **Intervals.icu**. Connect an **FTMS Smart Trainer** (plus optional HRM) or launch in **AI Simulation Mode**.
5. **Roll Out**: Starts behind the **Neutral Pace Car** in 3D before the flag drops. Drag the divider above the elevation profile to resize it, press **`H`** to toggle the HUD, and race.

---

## Game Modes & Race Formats

### Single Race
Race any built-in or custom GPX course as a standalone event:
- **Grand Tour Stage**: Full multi-team peloton racing for the stage win.
- **Team Race**: Pick your squad (**3–8 riders**, default **4**), captain, and roles.
- **World Championships**: National-team peloton racing for the Rainbow Jersey.
- **National Championships**: Single-nation field racing for the national jersey.
- **Difficulty (AI Energy Drain)**: **Easy** `1.10x` (AI drains 10% faster) · **Normal** `1.00x` · **Hard** `0.90x` · **Expert** `0.80x`.

### Stage Race
Multi-stage tour with **3 independent save slots** and a locked squad (**3–8 riders**, default **4**):
- **General Classification (GC — Yellow)**: Lowest cumulative time minus bonuses.
- **Points / Sprint (Green)**: Intermediate sprints (`10–6–4–2–1` pts + `3/2/1s` bonus) and flat/rolling finishes (`15–12–10–8–6–5–4–3–2–1` pts + `10/6/4s` bonus).
- **KOM / QOM (Polka-Dot)**: Categorized climbs (`HC`, `Cat 1–4`) and summit finishes.
- **Team Classification**: Combined top-rider times across your squad.
- **Overnight Glycogen**: Finishing with **`>= 25%`** glycogen resets tomorrow to **100%**. Below 25%, starting glycogen scales linearly from **80%** (at 0%) to **100%** (at 25%).

### Season Mode
Lead an **18-team WorldTour season** across **9 events** and **26 race days** (**3 save slots**, **3–8 riders/team**, default **4**):
- **Calendar**: 6 Classics (including 2 Tier-1 Monuments), two 5-stage Stage Races, and the 10-stage **Tour de France / Grand Tour Finale**.
- **Fatigue (0–100)**: Racing builds fatigue that scales pre-race output down up to **-8% CP**, **-30% W'**, and **-20% Sprint** at 100 fatigue.
- **Recovery & Skipping**: Overnight stage recovery is **-5 fatigue** (**-15** and 100% glycogen on the Stage 5 Rest Day). Skipping a Classic/Monument recovers **-20**, a 5-stage race **-45**, and the Grand Tour resets fatigue to **0**.

### Career Mode (3-Slot RPG Pro Career)
Build a multi-season career across **3 save slots**—either start as a **Neo-Pro** or take over an existing pro:
- **Progression & Contracts**: Navigate evolving seasons with **Z2 discipline**, **DS Trust**, team tiers, contract negotiations, and **Team Shootout** events.
- **Adaptive Training Sessions**: Complete structured workouts, **recon runs**, **Bot-ERG** race packs, and **companion escort** rides. Use **`E`** to cycle training control mode (non-recon), **`,` / `.`** for **−5W / +5W** target adjustments, and **`[` / `]`** to jump between structured workout intervals.

### Training Ride (Group Ride & Chaingang)
Non-competitive paceline workouts with automatic regrouping when riders drift off the back:
- **Group Ride (`1`–`5`)**: Adjustable **15s–2m** pull turns (15s steps). Switch intensity live: **`1` Warmup / Cooldown** (matches your speed), **`2` Easy Z2** (75% CP), **`3` Tempo** (90% CP), **`4` Threshold** (100% CP), **`5` TTT** (115% CP).
- **Chaingang (`1`–`6`)**: Rotating two-line paceline—**`1` Endurance** (Z2), **`2` Tempo / Sweet Spot** (Z3/SS), **`3` Smashfest** (Z4), **`5` Regroup** (single-file recovery), **`6` Roll** (resume rotation).

### Continue Ride
Resume any saved Stage Race, Season event, Single Race, or Training Ride, or access your **5 most recent `.FIT` ride backups** for download or upload to **Intervals.icu**.

---

## Bluetooth Smart Trainer, CP Curve & Virtual Gearing

Open **BLE & CP Curve Lab** from the Title Screen, Start-Line Pairing modal, or **Pause Menu → Trainer & Sim**.

### Connecting Sensors
- **FTMS Smart Trainers** (Wahoo, Tacx, Elite, Saris, Zwift Hub): Live watts/cadence plus real-time grade, rolling surface, and draft resistance.
- **Power Meters & HRMs**: Pair standalone power meters on rollers/dumb trainers and optional heart rate straps for HUD + `.FIT` export.

> **Browser Note**: Web Bluetooth requires **Chrome**, **Edge**, or **Opera** (unsupported in Safari/Firefox).

### CP Curve Scaling & Body Profile
- Enter your real **CP**, **Max Sprint**, optional **W'**, **Weight** (`35–140 kg`), and **Height** (`cm`)—or sync `42d / 90d / 1y / All` estimates from **Intervals.icu**.
- **Up to CP (Zones 1–4)**: Scales linearly onto your chosen pro's CP for 1:1 aerobic feel.
- **Above CP**: Uses a 3-parameter Morton power-duration curve for realistic punches and sprints.
- Toggle **CP Scaling** off anytime to ride raw 1:1 watts.

### Trainer Feel & Virtual Gearing
- **Trainer Difficulty (0%–100%)**: Scales climb resistance without changing in-game speed per watt.
- **Power Smoothing**: Switch between **1s** (snappy) and **3s** (smoothed) wattage.
- **Virtual Drivetrain**: Set your **Max Chainring** (default `50T`) and **Min Cog** (default `11T`) so compact or 1x bikes don't spin out on fast flats/descents.

### Riding Without a Trainer (AI Simulation Mode)
- Toggle between **Auto** (follows team orders and auto-fuels) and **Manual** (HUD wattage slider with CP marker plus Coast / Easy / CP / Attack / Sprint presets).
- Press **`↑`** for **+25W** manual target (use **`,` / `.`** for **−5W / +5W**, or the HUD slider).
- Playback speed (**`1x`**, **`2x`**, **`4x`**, **`8x`**) is available in the **Pause Menu** when no live trainer is connected.

---

## 3D Broadcast View, Cameras, Weather & Graphics

### Cameras, Terrain & Weather
- **5 Broadcast Cameras (`C` / `Shift + C`)**: Cycle forward or back through **Chase**, **First Person**, **Rear Moto**, **Side (2.5D)**, and **Helicopter**.
- **Look Back (`Hold ↓`)**: Glance back over your shoulder at chasers.
- **Terrain Color Mode (`T` or `M`)**: Cycle **Full Satellite**, **Blended**, and **Vertex Colors**.
- **Live Weather (`W`)**: Cycle **Live** (Open-Meteo real-time course weather), **Clear**, **Partly Cloudy**, **Overcast**, **Misty**, **Rain** (wet-road braking physics), and **Snow**.

### 3D Graphics Presets (`Low` / `Med` / `High` / `Ultra`)
Change presets live from **Settings** or the **Pause Menu** (saved locally):

| Preset | DPR Cap | Shadows | Draw Distance | Scenery | Clouds & AA | Name Tags |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Low** | `1.0x` | Off | `2.3 km` (`0.45x`) | `22%` | Flat sky · AA off | `8` |
| **Med** | `1.25x` | `512px` | `3.6 km` (`0.70x`) | `55%` | Simplified · AA on | `14` |
| **High** | `1.5x` | `1024px` | `5.2 km` (`1.00x`) | `100%` | Full clouds · AA on | `24` |
| **Ultra** | `1.5x` | `2048px` | `9.0 km` (`1.73x`) | `100%` (`430m` hero trees) | Full clouds · AA on · extra lookahead | `32` |

### Additional Settings Toggles
- **Small Screen HUD**: Enlarges core metrics (speed, power, HR, cadence, grade, gear) and collapses side panels into tap-to-expand strips.
- **Auto Brake Feathering**: Smoothly feathers brakes when closing on a wheel ahead to hold draft; surge harder or tap **`←` / `→`** to pass. Turn off for looser breakout passing.
- **Enhanced Scenery V1**: Broadleaf crown normals, OSM height fallbacks, and strict tree clearances (A/B toggle).
- **Enhanced Scenery V2**: Slope-grounded plinths, metric window facades, and `40m` tree LOD cross-fade (A/B toggle).
- **Sound & FPS Counter**: Toggle race audio effects and corner FPS readout (`F`).

---

## In-Race Tactics & Physiology

### Drafting, Wheel Lock & Cornering
- **3D Metric Drafting**: Evaluates live 3D coordinates behind every rider. Wakes reach **20m** (tapering past 15.5m), skew in crosswinds (`>= 18 km/h`) to form echelons, and stack up to **78% drag reduction** deep in the pack.
- **Cornering & Surfaces**: **Cobbles** and **Sterrato (Gravel)** raise rolling resistance; **Rain** lowers grip. Riders track racing apexes and feather brakes for tight turns.
- **Lane Steering (`←` / `→`)**: Hold left or right side of the road for **45s** to shelter in crosswinds or move up outside; tap the opposite arrow to return **Center**.

### W', Glycogen, Gels & Feed Zones
- **W' (Anaerobic Battery)**: Drains above CP; recharges only **below 97% CP** (slowed at low glycogen). Holds steady between `97%–100% CP`. Hitting `0` caps manual sim output to CP.
- **Glycogen & Bonk**: Tank scales by `weightKg × 22 kcal/kg` and rider phenotype (`-15%` Sprinters to `+25%` Classics). Hitting **0%** in manual sim triggers a bonk (`65% CP` cap until glycogen `>= 5%` and W' `> 25%`).
- **Energy Gels (`2/2` pockets)**: Queues **+12% glycogen** absorbed over **15 race minutes** (`+0.8%/min`). Strict 1-gel gut cap; riding above CP halves absorption speed.
- **Feed Stations**: Roll through at **`<= 125% CP`** for **+1 gel** (max `2/2`). Faster passes miss the musette.

### Team Orders, Domestiques & Paceline Flow
- **Leaders (`1`–`6`)**: **`1` Sit In** · **`2` Pace** · **`3` Lead Out** · **`4` Break** · **`5` Form Sprint Train** · **`6` Full-Gas Sprint Train** (non-solo races).
- **Domestiques (`DOM`)**: Follow live **Directeur Sportif (DS)** directives and target-watt pulls, or press **`5`** to toggle **Domestique Pilot**.
- **Switch Riders**: Click any teammate in the **Team Control Sidebar** to take over directly.
- **Rotate Off (`O`)**: Swing laterally clear (`>= 1.0m`) at matched pace, ease off to the tail (`2.2m`), and rejoin automatically (press **`O`** again to merge early).
- **Yell (`Y`) & Breakaway Harmony**: Urge reluctant rivals to pull; in small breaks, balance **Take Pulls** (high harmony) vs. **Sit In** (saves energy).
- **Live Meters**: **Baroudeur Meter** triggers after **15s** in a `1–3` rider breakaway (`s/min` gap trend). **Chasse Patate Meter** triggers after **30s** caught solo between groups.

---

## Controls & Keyboard Shortcuts

| Category | Key | Action |
| :--- | :--- | :--- |
| **Playback & UI** | `Space` | Start race (Title Screen) / Pause & Resume |
| | `P` / `Esc` | Pause Menu / Close active modal |
| | `H` | Toggle HUD overlays |
| | `G` | Toggle Mini-Map |
| | `L` | Toggle Standings & Classifications (non-Group Ride) |
| **Riding & Braking** | `←` / `→` | Step **Left** / **Right** lane for 45s (opposite returns **Center**) |
| | `Hold B` | **Feathered Brakes** (ramps smoothly firmer while held) |
| | `O` | **Rotate Off** the front (press again to merge early) |
| | `Y` | **Yell** at groupmates to share pulls |
| | `↑` | Increase manual sim target by **+25W** |
| **Race Team Orders** | `1` | **Sit In** — Conserve W' in the wheels |
| | `2` | **Pace** — Steady threshold pulls |
| | `3` | **Lead Out** — High-tempo train / bridge |
| | `4` | **Break** — Launch a teammate up the road |
| | `5` | **Form Sprint Train** (or toggle **Domestique Pilot**) |
| | `6` | **Full-Gas Sprint Train** (non-solo races) |
| **Chaingang (`1`–`6`)** | `1` / `2` / `3` | **Endurance (Z2)** / **Tempo (Z3/SS)** / **Smashfest (Z4)** |
| | `5` / `6` | **Regroup** (single-file) / **Roll** (resume rotation) |
| **Group Ride (`1`–`5`)** | `1` / `2` / `3` | **Warmup** / **Easy Z2 (75%)** / **Tempo (90%)** |
| | `4` / `5` | **Threshold (100%)** / **TTT (115%)** |
| **Career Training & ERG** | `E` | Cycle training control mode (non-recon) |
| | `,` / `.` | Adjust target watts **−5W / +5W** (workout, ERG, Bot-ERG, Team Bus & manual sim) |
| | `[` / `]` | Jump to previous / next structured workout interval |
| **Cameras & World** | `C` / `Shift + C` | Cycle 5 cameras (**Chase**, **First Person**, **Rear Moto**, **Side (2.5D)**, **Helicopter**) |
| | `Hold ↓` | Look back over shoulder |
| | `T` / `M` | Cycle **Satellite** / **Blended** / **Vertex** terrain |
| | `W` | Cycle **Live** and 6 weather presets |
| | `N` | Toggle 3D rider name & bib tags |
| **Elevation & Trainer** | `+` / `=` / `Z` | Zoom in on elevation profile |
| | `-` / `_` / `X` | Zoom out on elevation profile |
| | `0` | Reset elevation zoom to full course |
| | `K` | Mark a **Manual Lap** in `.FIT` recording (trainer connected) |
| **Overlays & Debug** | `V` | Toggle 3D aerodynamic draft cone |
| | `D` | Toggle **Paceline Debug** overlay |
| | `F` | Toggle FPS counter |
| | `Shift + V` | Toggle Pack Solver (**V1 / V2**) |
| | `Shift + D` | Cycle **Racing Line Debug** (Off / Tracking / Corridor Edges) |
| | `Shift + F` | Toggle Performance Profiler |

> **Tip:** Drag the divider bar above the elevation profile to resize it vertically, or double-click to reset. Open the **Quick Controls** tab at the top of the in-game guide for a compact mid-ride cheat sheet.

---

## Custom GPX Routes, Stage Races & Rider Database

### Routes & GPX Studio
- **Import GPX**: Load `.gpx` files from Strava, Garmin, Komoot, or RideWithGPS with real-world terrain/OSM scenery.
- **Surfaces & Laps**: Paint **Tarmac**, **Cobbles**, or **Sterrato** sectors, add lap counts, and pick scenery themes.
- **Feed Stations**: Use **Auto-Add Feed Stations** (~every **60 min**) or click the elevation chart directly.
- **Export/Import `.json`**: Share customized routes with surfaces, feed zones, and GPS coordinates intact.

### Stage Race Editor (Custom Tours)
- Create a custom tour with **`+ New Tour`**, add built-in or `.gpx` stages, and lock team size (**3–8 riders**).
- Place categorized KOM summits (`HC`–`Cat 4`), Intermediate Sprints, and Feed Stations automatically or by clicking the elevation chart.
- Save locally (**3 tour save slots**) or export as a portable `.json` file.

### Rider Database (`DB`)
- Export/import `.csv` rosters with validation, customize team kit jersey/accent/helmet colors, and inspect the **Phenotype Guide** (`GC`, `Climber`, `Sprinter`, `Classics`, `Time Trialist`, etc.).

---

## Race History, Intervals.icu, FIT Export & Cloud Sync

### Race History & Palmares
- Automatically logs smart-trainer **Single Races** and **Stage Races** (excludes Training Rides and AI Simulation sessions).
- Tracks career wins, podiums, distance, climbing, best Normalized Power, **Trophy Cabinet**, **Course PRs**, and `.json` backup/merge.

### `.FIT` Export, Crash Recovery & Intervals.icu
- Connected smart trainers/power meters auto-record 1-second Garmin-compliant `.FIT` files (power, cadence, speed, grade, GPS, HR, and **`K`** manual laps).
- Download `.FIT` files or use **1-click Intervals.icu upload** and CP Curve sync.
- Your **5 most recent `.FIT` backups** are kept in browser storage under **Continue Ride** and **Race History**.

### Google Drive Cloud Save
- Sign in with Google to save **`chasse-patate-cloud-save.json`** inside your own Drive's hidden **`appDataFolder`** (no developer server, no access to personal Drive files).
- Syncs **Season**, **Stage Race**, **Career**, saved Single/Training Rides, Race History, custom GPX/tours, CSV rosters/palettes, and your CP Curve profile, with side-by-side **Merge / Load / Upload** conflict protection.
