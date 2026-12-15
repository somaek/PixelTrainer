# Chasse Patate: World Tour Racing

Welcome to **Chasse Patate: World Tour Racing** — a WorldTour cycling simulator featuring a **Three.js 3D broadcast engine** (retro **GameCube** and **N64** visual presets, multi-tier real-world DEM mountain vistas, satellite imagery, live daytime weather, and procedural WorldTour cyclists) alongside a toggleable classic **2D 16-bit pixel-art view** (`9`). Pair your Bluetooth smart trainer (or roll out in AI Simulation Mode), choose a Men's or Women's WorldTour squad, and battle across real GPX classics, cobbles, gravel sectors, multi-stage Grand Tours, and full seasons.

> **Why "Chasse Patate"?** In cycling slang, a *chasse patate* ("potato chase") is the painful purgatory of chasing solo in the wind between the breakaway up the road and the peloton behind. Learn to draft, time your efforts, fuel smartly, and use your teammates so you never get caught in no-man's-land!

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

1. **Choose Your Division & Graphics Quality**: On the Title Screen, toggle between **Men's Tour** and **Women's Tour** to set the active WorldTour peloton, teams, and rider ratings. Use the top-left **3D Quality** selector (**`FULL`**, **`MED`**, **`LOW`**) if you want to tune visual fidelity for your hardware (defaults to **Full**, or auto-selects **Medium** on 4 or fewer CPU cores).
2. **Pick a Ride Mode**:
   - **Single Race** for a one-day classic or standalone stage.
   - **Stage Race** for a multi-day tour with GC, Sprint, and KOM jerseys.
   - **Season** for a 9-event, 18-team WorldTour campaign with cumulative points and fatigue management.
   - **Training Ride** (compact cyan button above the main cards) for a structured, non-competitive team paceline workout.
   - **Continue Ride** to resume a saved event or manage your recent `.FIT` backups.
3. **Select Your Course & Squad**: Pick a course (or tour), set the race format, difficulty, and team size (defaults to **4 riders per team**, customizable from **3 to 8**), and choose the pro rider and teammates you want to ride with.
4. **Calibrate & Pair at the Start Line**:
   - Open **BLE & CP Curve Lab** (from the Title Screen or Start-Line Pairing modal) to enter your real **Critical Power (CP)**, **Max Sprint**, **Weight (kg)**, **Height (cm)**, and bike gearing—or connect **Intervals.icu** to sync power-curve estimates automatically.
   - Click to connect your Bluetooth **FTMS Smart Trainer** (or Power Meter + Heart Rate Monitor), or launch in **AI Simulation Mode** using keyboard and HUD controls.
5. **Roll Out**: Every race begins behind the **Neutral Pace Car** in full-viewport 3D before the flag drops. Tuck into the wheels, watch the stretchable elevation profile at the bottom of the screen (drag its divider bar to resize, and toggle the translucent HUD anytime with **`H`**), and start racing!

---

## Game Modes & Race Formats

### Single Race
Race any built-in or custom GPX course as a standalone event with your choice of format and difficulty:
- **Grand Tour Stage**: Full multi-team pro peloton racing for the stage win.
- **Team Race**: Pick your WorldTour squad, captain, and customizable team size (**3–8 riders per team**, default **4**), assign roles, and race tactically with teammates.
- **World Championships**: National-team peloton racing for the Rainbow Jersey.
- **National Championships**: Compete against riders from a single nation for the national champion's jersey.
- **Difficulty Levels**:
  - **Easy**: AI riders drain energy 10% faster than you (`1.10x`).
  - **Normal**: Equal physiological drain for you and the peloton (`1.00x` parity).
  - **Hard**: AI riders drain energy 10% slower (`0.90x`).
  - **Expert**: AI riders drain energy 20% slower (`0.80x`) for a true WorldTour test.

### Stage Race
Build or load a multi-stage tour where every second counts across multiple days (supports **3 independent save slots**):
- **Jerseys & Classifications**:
  - **General Classification (GC — Yellow)**: Lowest cumulative race time minus time bonuses.
  - **Points / Sprint (Green)**: Awarded at Intermediate Sprint banners (`10–6–4–2–1` pts + `3 / 2 / 1s` bonus) and flat/rolling stage finishes (`15–12–10–8–6–5–4–3–2–1` pts + `10 / 6 / 4s` finish bonus).
  - **King/Queen of the Mountains (KOM — Polka-Dot)**: Awarded at categorized climbs (`HC`, `Cat 1`, `Cat 2`, `Cat 3`, `Cat 4`) and summit finishes.
  - **Team Classification**: Combined top-rider times across your locked squad.
- **Multi-Day Strategy & Overnight Glycogen Carry-Over**: Your squad (customizable **3–8 riders**, default **4**) stays locked across the tour. Finishing a stage with **`>= 25%`** glycogen restores starting glycogen to **100%** next morning; finishing depleted (`< 25%`) linearly carries over fatigue, scaling tomorrow's starting glycogen from **80%** (at 0% remaining) up to **100%** (at 25% remaining). Pause and save mid-stage or between stages anytime.

### Season Mode
Lead an **18-team WorldTour campaign** across a **9-event, 26-race-day calendar** (up to **3 save slots**, customizable **3–8 riders per team**, default **4**):
- **Calendar Structure**: 4 Classics, 2 Tier-1 Monuments, two 5-stage Stage Races, and the 10-stage **Grand Tour Finale**—all awarding individual and team season points.
- **Season Fatigue & Pre-Race Penalties**: Every race adds physiological fatigue (**0–100**). Entering an event fatigued reduces effective performance linearly—up to **-8% CP**, **-30% W'**, and **-20% Sprint Power** at 100 fatigue—alongside stage-race `< 25%` overnight glycogen carry-over.
- **Calendar Recovery & Skipping**: Active stage-race riders recover **-5 fatigue** overnight between stages, plus **-15 fatigue** (and a reset to **100%** starting glycogen) on the mid-Grand Tour Rest Day after Stage 5. Skipping a Classic/Monument recovers **-20 fatigue**, skipping a 5-stage race recovers **-45 fatigue**, and skipping the 10-stage Grand Tour resets fatigue to **0**. You can also save and resume mid-event inside Season Mode.

### Training Ride (Paceline Workout)
A non-competitive group workout with teammates of your choice (from 1 solo rider up to a full squad):
- Rotate smooth paceline pulls with adjustable **15s to 2m** turn durations (in 15-second steps).
- Zero attacks or race eliminations — if the group splits, automatic regrouping slows the front to let dropped riders catch back on.
- Switch the group's pull intensity on the fly with keys **`1`–`5`**:
  - **`1` Warmup / Cooldown**: The group matches your speed so you can spin up or cool down freely.
  - **`2` Easy Z2**: Teammates pull at **75% CP**.
  - **`3` Tempo**: Teammates pull at **90% CP**.
  - **`4` Threshold**: Teammates pull at **100% CP**.
  - **`5` TTT**: Team Time Trial pulls at **115% CP**.

### Continue Ride
Open **Continue Ride** from the Title Screen to resume any saved Stage Race (3 slots), Season event, Single Race, or Training Ride — or to inspect, download, or upload your **5 most recent `.FIT` ride backups** if your browser tab or computer closed mid-session.

---

## Bluetooth Smart Trainer, CP Curve & Virtual Gearing

Open **BLE & CP Curve Lab** (from the Title Screen, Start-Line Pairing modal, or **Pause Menu -> Trainer & Sim**) to configure your hardware, physiology profile, and power scaling.

### Connecting Sensors
- **FTMS Smart Trainers** (e.g., Wahoo KICKR, Tacx Neo/Flux, Elite, Saris, Zwift Hub): Streams live wattage and cadence while receiving real-time road gradient, surface rolling resistance, and drafting wind-resistance feedback from the game.
- **Cycling Power Meters**: Supported as a power source if you ride dumb trainers or rollers.
- **Heart Rate Monitors (HRM)**: Optional pairing for live HR display and inclusion in exported `.FIT` files.

> **Web Browser Note**: Web Bluetooth requires **Google Chrome**, **Microsoft Edge**, or **Opera** (Safari and Firefox do not support Web Bluetooth). In the installed desktop app, Bluetooth works natively.

### How CP Curve Scaling Works, Body Profile & Intervals.icu Sync
You don't need a 450W pro threshold to race wheel-to-wheel with WorldTour pros:
1. Enter your real **Critical Power (CP)**, **Max Sprint** wattage, optional **W'** anaerobic reserve, plus your **Weight (kg)** (`35–140 kg`) and **Height (cm)** so W/kg, aerodynamic scaling, and glycogen pools reflect your profile—or connect **Intervals.icu** inside the lab to sync power-curve estimates (`42d` / `90d` / `1y` / `All`) automatically.
2. **Below & up to CP (Zones 1–4)**: Your real watts scale linearly onto your chosen pro rider's Critical Power. Riding at your exact CP produces your pro's exact CP, so every aerobic effort feels 1:1.
3. **Above CP (Attacks & Sprints)**: Uses a 3-parameter Morton power-duration curve so your hard 30-second punches and maximal sprints translate naturally onto your pro's anaerobic and sprint capacity.
4. Prefer raw 1:1 watts? Toggle **CP Scaling** off at any time in **BLE & CP Curve Lab**.

### Trainer Difficulty, Smoothing & Virtual Gearing
- **Trainer Difficulty (0%–100%)**: Scales how strongly steep climbs feel on your FTMS trainer without changing your in-game speed for a given wattage. Lowering it acts like putting a wider climbing cassette on your bike.
- **Power Smoothing (1s / 3s)**: Choose snappy 1-second readings or smoother 3-second rolling wattage.
- **Virtual Drivetrain Gearing**: Enter your physical bike's **Max Chainring** (default `50T`) and **Min Cog** (default `11T`). The simulator compares your top gear to a WorldTour pro setup for the current course (flat classic vs. alpine summit) and adjusts trainer resistance on fast sections so compact or 1x drivetrains don't spin out at 55+ km/h.

### Riding Without a Trainer (AI Simulation Mode)
If no Bluetooth trainer is connected, you can still play every mode:
- Use the bottom-right cockpit to switch between **Auto** (AI follows your tactical team orders and auto-fuels) and **Manual** wattage control (slider with CP anchor marker plus 5 quick effort presets: Coast, Easy, CP, Attack, Sprint).
- Press **`↑`** to raise manual wattage by **25W** (in 2D mode, **`↓`** lowers wattage by **25W**; in 3D mode, **`↓`** looks back so use the HUD slider or effort presets to ease off).
- Adjust simulation playback speed (**`1x`**, **`2x`**, **`4x`**, **`8x`**) inside the **Pause Menu (`P` / `Esc`)** (simulation speed controls are disabled while a live BLE smart trainer is connected).

---

## 3D Broadcast View, Cameras, Weather & Graphics

### Default 3D Engine & 2D Classic Toggle
- **3D Broadcast Renderer (Default)**: Features articulated WorldTour cyclists (ankling, out-of-saddle climbing, aero tucks, sit-up cooling, and spoke blur), smooth centripetal road curves with guardrails and retaining walls, OSM landcover scenery, real DEM mountain vistas, and a live Neutral Pace Car.
- **Style Presets (`G`)**: In 3D mode, press **`G`** to switch between **GameCube** (smooth shading, up to 2x DPR) and **N64** (retro 1.0x pixel texture look).
- **Classic 2D View (`9`)**: Press **`9`** anytime to swap between **3D** and the **2D (16-Bit)** side-scrolling pixel renderer.

### Broadcast Cameras & Look-Back
- **5 Camera Angles (`C` / `Shift + C`)**: Cycle forward or backward through **Chase**, **First Person**, **Rear Moto**, **Side (2.5D)**, and **Helicopter** views.
- **Look Back (`Hold ↓`)**: Hold the Down Arrow key in 3D mode to glance back over your shoulder at chasers and gaps behind you.

### Terrain Layer, Live Weather & Overlays
- **Terrain Color Mode (`T` or `M` in 3D)**: Cycle between **Full Satellite** imagery, **Blended**, and **Vertex Colors**.
- **Daytime Weather System (`W` in 3D)**: Cycle between **Live** real-time local course weather (via Open-Meteo), **Clear**, **Partly Cloudy**, **Overcast**, **Misty**, **Rain**, and **Snow**. **Rain** wets the tarmac, creating realistic wet-road braking physics in corners.
- **In-Race Visual Overlays**:
  - **`H`**: Toggle all HUD overlays for a clean broadcast view.
  - **`N`**: Toggle projected 3D rider name/bib tags.
  - **`V`**: Toggle the 3D aerodynamic draft cone & pocket visualizer.
  - **`D`** (or HUD **`PL`** button): Toggle the **Paceline Debug** overlay showing rider rotation states, working lane anchors, and spacing.
  - **`F` / `Shift + F`**: Toggle the **FPS Counter** (`F`) or **Performance Profiler** (`Shift + F`).

### 3D Graphics Quality Presets (`Full` / `Medium` / `Low`)
Switch quality live from the Title Screen (top-left) or the **Pause Menu (`P` / `Esc`)** without resetting your race; your choice is saved in `localStorage` (and defaults automatically to **Medium** on systems with 4 or fewer CPU cores when no preference is saved):
- **Full**: 2048px dynamic shadows, 100% instanced trees/buildings/clutter, full draw distance, atmospheric clouds, antialiasing on, up to `2.0x` DPR.
- **Medium**: 1024px shadows, ~55% scenery density, ~70% draw distance with closer haze, simplified clouds, `1.25x` DPR cap (`1.0x` on HiDPI screens).
- **Low**: Shadow maps and antialiasing off (flat contact shadows remain under every bike), ~22% sparse landmark scenery, ~48% draw distance, flat sky, `1.0x` DPR, and simplified distant wheel animation while keeping full HUD and physics fidelity.

---

## In-Race Tactics & Physiology

### Slipstream Drafting, Soft Wheel Lock & Cornering Physics
- **3D Metric Drafting (Default)**: Evaluates exact 3D longitudinal and lateral coordinates behind every rider ahead. Single-rider wakes stretch up to **20 meters** (tapering smoothly from 15.5m to 20m), skew sideways in strong crosswinds (`>= 18 km/h`) to form echelons, and stack inside the peloton for up to **78% drag reduction** deep inside a sheltered pocket. (In 2D mode, drafting spans 8–18m with up to 32% single-wheel and 44% pack shelter.) On an FTMS trainer, you physically feel resistance lighten in the slipstream.
- **Soft Wheel Lock & Breakout Blocking (3D)**: Holding a wheel softly cushions minor speed ripples so followers stay locked in line; produce a decisive wattage surge above the breakout threshold or step sideways (`←` / `→`) to move around a wheel cleanly.
- **Cornering, Braking & Road Surfaces**: Watch the elevation profile for **Cobbles** and **Sterrato (Gravel)** sectors where rolling resistance spikes. Riders track racing apexes through curves and progressively feather brakes when approaching sharp hairpins, rough surfaces, or wet roads (`Rain` reduces lateral tire grip).

### Tactical Lane Positioning (`←` / `→`)
- Tap **`←`** or **`→`** (or click **Left / Center / Right** in the HUD) to steer toward the left or right edge of the road for **45 seconds**—ideal for moving up on the outside of a pack, hugging the sheltered side of a crosswind echelon, or lining up corners.
- Tap the **opposite arrow key** (or **Center**) to cancel back to automatic center-line AI positioning anytime. Lane preference automatically yields during rotate-offs, attacks, bridges, and sprints.

### Managing W' (Anaerobic Battery), Glycogen, Gels & Feed Stations
- **W' (Anaerobic Reserve)**: Displayed as your anaerobic battery. Any effort **above Critical Power** drains W'.
  - W' only recharges when pedaling **below 97% of CP**—spinning easy in the draft refills it fastest, while low glycogen proportionally slows reconstitution (down to a 5% floor).
  - Between **97% and 100% CP**, W' holds steady without recharging.
  - If W' hits `0`, manual sim power is capped down to CP until you recover.
- **Glycogen Stores & Avoiding the Bonk**: Every kilojoule burned draws down your rider's glycogen tank (`weightKg x 22 kcal/kg` scaled by each rider's **phenotype** multiplier—from `-15%` for Sprinters up to `+25%` for Classics specialists). In Manual Simulation mode, hitting **0% glycogen** causes a **hunger knock (bonk)** capping output at **65% CP** until absorbed glycogen reaches `>= 5%` and W' > `25%`.
- **Energy Gels (Slow Gut Absorption)**:
  - Riders start with **2 gels** (`2/2` pockets). Taking a gel queues **+12% glycogen** in the gut that absorbs gradually over **15 race minutes** (`+0.8%/min`).
  - **Strict 1-Gel Gut Cap**: You cannot stack a second gel until the current one finishes digesting, and any absorption above 100% is wasted.
  - **Intensity Penalty**: Riding **above Critical Power** slows gut absorption to **0.5x speed**. Click the HUD **Gel** button (or press **`G`** in 2D mode) early before hard climbs.
- **Feed Stations**: Passing a marked **Feed Station** at or below **125% CP** picks up a musette (**+1 gel**, up to `2/2`). Attacking above **125% CP** through the feed zone misses the pickup!

### Team Radio Orders, Domestique Duties & Switching Riders
- **As a Team Leader (`L1` / `L2` / `L3`)**: Direct your domestiques with keys **`1`–`4`** (or the bottom HUD buttons):
  - **`1` Pace**: Domestiques move to the front and rotate steady threshold pulls.
  - **`2` Sit In**: Teammates tuck into the wheels and conserve W'.
  - **`3` Lead Out**: High-tempo lead-out train or aggressive bridge to a group up the road.
  - **`4` Break**: Launch a teammate up the road to infiltrate or establish a breakaway.
- **As a Domestique (`DOM`)**: When you choose to ride as a domestique, you'll receive live **Directeur Sportif (DS)** radio directives tailored to your stage job (protecting a leader, pacing climbs, or launching a lead-out), complete with a target wattage meter for structured pulls.
- **Switching Riders**: Click any teammate's card in the **Team Control Sidebar** at any time to take direct control of them.

### Paceline Rotation, Yelling, Breakaway Cooperation & Live Meters
- **Rotate Off (`O`)**: When taking a turn on the front (or sitting near the front), press **`O`** or click **Rotate Off**. The game uses a two-step position-driven swing-off: you move laterally clear of the working line (`>= 1.0m`) at matched pace first so followers hold a straight single-file column without braking, ease off smoothly in the drop lane until clear behind the tail wheel (`2.2m`), and automatically rejoin the tail (or press **`O`** again to merge early).
- **Yell at the Group (`Y`)**: If riders sitting on your wheel aren't contributing, hit **`Y`** (or click **Yell**) to urge the group to share the work.
- **Breakaway Cooperation**: In a small breakaway, toggle between **Take Pulls** (keeps **Group Harmony** high so rivals share turns) and **Sit In** (saves energy, risking lower harmony and counter-attacks).
- **Baroudeur & Chasse Patate Meters**:
  - **Baroudeur Breakaway Meter**: Appears after **15 seconds** off the front in a small breakaway (**1–3 riders**), tracking live gap to the chasers and whether the gap is growing or shrinking in `s/min`.
  - **Chasse Patate Meter**: Appears after **30 seconds** caught solo between two groups, showing equilibrium speed, gap ETAs ahead and behind, and whether you're bridging or fading.

---

## Controls & Keyboard Shortcuts

| Category | Key | Action |
| :--- | :--- | :--- |
| **Playback & UI** | `Space` | Start race (from Title Screen) / Pause & Resume |
| | `P` or `Esc` | Open **Pause Menu** (Resume, Graphics Quality, Difficulty, Audio Mute, Sim Speed) |
| | `H` | Toggle all live HUD overlays |
| | `L` | Toggle Live Standings & Classifications modal (races only) |
| | `F` | Toggle FPS counter |
| | `Shift + F` | Toggle Performance Profiler overlay |
| **3D View & Cameras** | `9` | Switch between **3D** and **2D (16-Bit)** renderers |
| | `C` / `Shift + C` | Cycle 5 camera angles (**Chase**, **First Person**, **Rear Moto**, **Side**, **Helicopter**) |
| | `Hold ↓` | Look Back over shoulder (**3D mode**) |
| | `G` | Toggle **GameCube** / **N64** 3D visual style (**3D mode**) |
| | `T` or `M` | Cycle **Satellite** / **Blended** / **Vertex** terrain colors (**3D mode**) |
| | `W` | Cycle **Live** and 6 preset sky/weather conditions (**3D mode**) |
| | `N` | Toggle 3D projected rider name & bib tags (**3D mode**) |
| | `V` | Toggle 3D aerodynamic draft cone visualizer (**3D mode**) |
| **Lane & Paceline** | `←` / `→` | Step to **Left** / **Right** side of road for 45s (tap opposite to return **Center**) |
| | `O` | **Rotate Off** the front (press again while dropping back to merge early) |
| | `Y` | **Yell** at groupmates to share pulls |
| | `D` | Toggle **Paceline Debug** overlay (working lanes & rotation states) |
| **Team Orders (Races)** | `1` | **Pace** — Domestiques rotate threshold pulls |
| | `2` | **Sit In** — Teammates shelter in wheels & save W' |
| | `3` | **Lead Out** — High-tempo lead-out / bridge |
| | `4` | **Break** — Send a teammate into the breakaway |
| **Paceline Pace (Training)** | `1` | **Warmup / Cooldown** — Group matches your speed |
| | `2` | **Easy Z2** — Pulls at 75% CP |
| | `3` | **Tempo** — Pulls at 90% CP |
| | `4` | **Threshold** — Pulls at 100% CP |
| | `5` | **TTT** — Pulls at 115% CP |
| **Elevation Profile** | `+` / `=` / `Z` | Zoom in on the course elevation map |
| | `-` / `_` / `X` | Zoom out on the course elevation map |
| | `0` | Reset elevation zoom to full course |
| **Smart Trainer Only** | `K` | Mark a **Manual Lap** in your `.FIT` recording |
| **Sim & 2D Mode** | `↑` | Increase manual target power by **25W** (Sim Mode) |
| | `↓` | Decrease manual power by **25W** in **2D** Sim Mode (use HUD slider/presets in 3D) |
| | `G` | Take an energy gel in **2D** mode (click HUD **Gel** button in 3D) |
| | `V` / `M` / `B` / `Shift + B` | **2D only**: toggle V2 sprites (`V`), mid terrain (`M`), far ridges (`B`), re-sample ridges (`Shift + B`) |

> **Tip:** Drag the divider bar above the Course Elevation Profile to stretch or shrink the profile vertically, or double-click the divider to reset the split.

---

## Custom GPX Routes, Stage Races & Rider Database

### Routes & GPX Studio
Click **Routes & GPX Studio** on the Title Screen (or **Routes** in the Pause Menu) to manage and customize courses:
- **Import Real Routes**: Load any `.gpx` file exported from Strava, Garmin Connect, Komoot, or RideWithGPS — elevation, distance, and GPS coordinates are automatically smoothed and streamed with real-world terrain/OSM scenery.
- **Edit Surfaces & Laps**: Paint custom **Tarmac**, **Cobbles**, or **Sterrato** sectors onto any route, repeat circuits with lap counts, and set the scenery theme.
- **Feed Stations**: Click **Auto-Add Feed Stations** (spaced dynamically roughly every **60 minutes** of expected peloton racing) or click the elevation chart to place custom feed zones.
- **Shareable `.json` Routes**: Export any edited course as a portable `.json` file (keeping all custom surfaces, feed zones, and GPS coordinates) and import it on another machine.

### Stage Race Editor (Custom Tours)
Open **Stage Race** from the Title Screen to choose a preset tour, pick a save slot (**3 slots**), or build your own from scratch:
- **Create From Scratch**: Click **`+ New Tour`** (or **+ Create New Tour...**) to start a custom tour, add any built-in route or `.gpx` file as stages, and set your team size (**3–8 riders**).
- **KOM & Sprint Banners**: Click **Auto-Detect KOM & Sprints** or click directly on a stage's elevation profile to place categorized KOM summits (`HC`–`Cat 4`), Intermediate Sprints, and Feed Stations, and choose whether the finish awards Sprint or KOM points.
- **Local Save & Export**: Custom tours are saved locally and can be exported as a single portable `.json` file.

### Rider Database (`DB`)
Click the **`🗄️ DB`** button beneath the **Men's Tour / Women's Tour** toggle on the Title Screen to open the **Rider Database**:
- Export the active division roster to `.csv` or import your own custom riders with live validation.
- Customize team kit jersey, accent, and helmet colors.
- Inspect the built-in **Phenotype Guide** showing how phenotypes (`GC`, `Climber`, `Sprinter`, `Classics`, `Time Trialist`, etc.) modify W', sprint power, CdA aero drag, and glycogen tank size.

---

## Race History, Intervals.icu, FIT Export & Cloud Sync

### Race History & Palmares
Open **Race History** from the Title Screen to review your smart-trainer racing career:
- **Automatic Logging**: Completed **Single Races** and **Stage Races** ridden on a connected smart trainer are logged automatically (Training Rides and AI Simulation sessions are excluded so your real trainer palmares stay authentic).
- **Career Overview**: Browse your Career Palmares (wins, podiums, distance, vertical meters climbed, best Normalized Power), unlock achievements in the **Trophy Cabinet**, compare **Course Personal Records (PRs)**, inspect full stage results, and access recent `.FIT` backups.
- **JSON Backup**: Export your entire Race History to a local `.json` backup file and import/merge it anytime.

### `.FIT` Activity Export, Crash Recovery & Intervals.icu Integration
Whenever you ride with a connected Bluetooth smart trainer or power meter, **Chasse Patate** automatically records a Garmin-compliant `.FIT` virtual cycling activity:
- **Recorded Data**: 1-second power, cadence, speed, distance, elevation, grade, GPS coordinates from the course GPX, heart rate (when an HRM is paired), plus any **Manual Laps** you triggered with **`K`**.
- **Download or 1-Click Intervals.icu Upload**: At the finish line or in the Pause Menu, download your `.FIT` file for **Strava**, **Garmin Connect**, **TrainingPeaks**, or **Intervals.icu**—or connect your **Intervals.icu** account for **1-click direct upload** and automatic CP Curve estimate syncing.
- **Automatic Crash Recovery Vault**: Your **5 most recent `.FIT` ride backups** are stored safely in browser storage. Open **Continue Ride** or **Race History -> FIT Backups** to download or upload any backed-up activity.

### Google Drive Cloud Save & Cross-Device Sync
Click **Sign in with Google** on the Title Screen (or inside **Continue Ride**) to sync your progress across devices:
- **Private App Data Storage**: Your cloud save (`chasse-patate-cloud-save.json`) is stored inside your own Google Drive's hidden **`appDataFolder`** — zero player data is hosted on any developer server, and the app cannot access any of your personal Google Drive files.
- **Complete Career Bundle**: Syncs your active **Season Mode** campaigns (**3 slots**), **Stage Races** (**3 slots**), saved Single & Training Rides, Trainer Race History, custom GPX routes, custom tours, **custom CSV rosters & team palettes**, and CP Curve profile.
- **Conflict Protection & Merge**: If you play on two different devices, the **Google Drive Cloud Save** modal compares both versions side by side so you can **Merge Both**, **Load from Drive**, or **Upload This Device** with explicit confirmation.
