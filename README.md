# Chasse Patate: World Tour Racing

Welcome to **Chasse Patate: World Tour Racing** — a 16-bit pixel-art WorldTour cycling simulator built for indoor smart trainers and tactical bike racing. Pair your Bluetooth smart trainer (or roll out in AI Simulation Mode), choose a Men's or Women's WorldTour squad, and battle across real GPX classics, cobbles, gravel sectors, and multi-stage Grand Tours.

> **Why "Chasse Patate"?** In cycling slang, a *chasse patate* ("potato chase") is the painful purgatory of chasing solo in the wind between the breakaway up the road and the peloton behind. Learn to draft, time your efforts, and use your teammates so you never get caught in no-man's-land!

## Table of Contents

- [Quick Start: Your First Ride in 60 Seconds](#quick-start-your-first-ride-in-60-seconds)
- [Game Modes & Race Formats](#game-modes--race-formats)
- [Bluetooth Smart Trainer, CP Curve & Virtual Gearing](#bluetooth-smart-trainer-cp-curve--virtual-gearing)
- [In-Race Tactics & Physiology](#in-race-tactics--physiology)
- [Controls & Keyboard Shortcuts](#controls--keyboard-shortcuts)
- [Custom GPX Routes & the Stage Race Builder](#custom-gpx-routes--the-stage-race-builder)
- [Race History, Palmares & FIT Export](#race-history-palmares--fit-export)

---

## Quick Start: Your First Ride in 60 Seconds

1. **Choose Your Division**: On the Title Screen, toggle between **Men's Tour** and **Women's Tour** to set the active WorldTour peloton, teams, and rider ratings.
2. **Pick a Ride Mode**:
   - **Single Race** for a one-day classic or standalone stage.
   - **Stage Race** for a multi-day tour with GC, KOM, and Sprint jerseys.
   - **Training Ride** for a structured, non-competitive team paceline workout.
3. **Select Your Course & Squad**: Choose a course (or tour), set the race format and difficulty, and pick the pro rider and teammates you want to ride with.
4. **Calibrate & Pair at the Start Line**:
   - Open **BLE & CP Curve Lab** (from the Title Screen or Start-Line Pairing modal) to enter your real **Critical Power (CP)**, **Max Sprint**, and bike gearing so your real-world wattage scales fairly onto your pro rider.
   - Click to connect your Bluetooth **FTMS Smart Trainer** (or Power Meter + Heart Rate Monitor), or click **Start in AI Simulation Mode** to ride with keyboard/HUD controls.
5. **Roll Out**: Every race begins behind the **Neutral Pace Car** before the flag drops. Tuck into the wheels, watch the elevation profile at the bottom of the screen, and start racing!

---

## Game Modes & Race Formats

### Single Race
Race any built-in or custom GPX course as a standalone event with your choice of format and difficulty:
- **Grand Tour Stage**: Full multi-team pro peloton racing for the stage win.
- **Team Race**: Pick your WorldTour squad and captain, assign roles, and race tactically with teammates.
- **World Championships**: National-team peloton racing for the Rainbow Jersey.
- **National Championships**: Compete against riders from a single nation for the national champion's jersey.
- **Difficulty Levels**:
  - **Easy**: AI riders drain energy 10% faster than you.
  - **Normal**: Equal physiological drain for you and the peloton.
  - **Hard**: AI riders drain energy 10% slower.
  - **Expert**: AI riders drain energy 20% slower for a true WorldTour test.

### Stage Race
Build or load a multi-stage tour where every second counts across multiple days:
- **Jerseys & Classifications**:
  - **General Classification (GC — Yellow)**: Lowest cumulative race time minus time bonuses.
  - **Points / Sprint (Green)**: Awarded at Intermediate Sprint banners (`10–6–4–2–1` pts + `3 / 2 / 1s` bonus) and flat/rolling stage finishes (`15–12–10–8–6–5–4–3–2–1` pts + `10 / 6 / 4s` finish bonus).
  - **King/Queen of the Mountains (KOM — Polka-Dot)**: Awarded at categorized climbs (`HC`, `Cat 1`, `Cat 2`, `Cat 3`, `Cat 4`) and summit finishes.
  - **Team Classification**: Combined top-rider times across your locked squad.
- **Multi-Day Strategy**: Your squad stays locked across the tour, overnight fatigue carries from stage to stage, and you can pause and save mid-stage or between stages to continue another day.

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
Open **Continue Ride** from the Title Screen to resume any saved Stage Race, Single Race, or Training Ride — or to recover an unsaved `.FIT` ride backup if your browser tab or app closed unexpectedly mid-session.

---

## Bluetooth Smart Trainer, CP Curve & Virtual Gearing

Open **BLE & CP Curve Lab** (from the Title Screen or the top bar's **Trainer & Sim** button) to configure your hardware and power curve.

### Connecting Sensors
- **FTMS Smart Trainers** (e.g., Wahoo KICKR, Tacx Neo/Flux, Elite, Saris, Zwift Hub): Streams live wattage and cadence while receiving real-time road gradient, surface rolling resistance, and drafting wind-resistance feedback from the game.
- **Cycling Power Meters**: Supported as a power source if you ride dumb trainers or rollers.
- **Heart Rate Monitors (HRM)**: Optional pairing for live HR display and inclusion in exported `.FIT` files.

> **Web Browser Note**: Web Bluetooth requires **Google Chrome**, **Microsoft Edge**, or **Opera** (Safari and Firefox do not support Web Bluetooth). In the installed desktop app, Bluetooth works natively.

### How CP Curve Scaling Works
You don't need a 450W pro threshold to race wheel-to-wheel with Tadej Pogačar or Demi Vollering:
1. Enter your real **Critical Power (CP)** (roughly your FTP / 1-hour sustainable wattage) and your **Max Sprint** wattage (plus optional custom **W'** anaerobic capacity).
2. **Below & up to CP (Zones 1–4)**: Your real watts scale linearly onto your chosen pro rider's Critical Power. Riding at your exact CP produces your pro's exact CP, so every aerobic effort feels 1:1.
3. **Above CP (Attacks & Sprints)**: Uses a 3-parameter Morton power-duration curve so your hard 30-second punches and maximal sprints translate naturally onto your pro's anaerobic and sprint capacity.
4. Prefer raw 1:1 watts? Toggle **CP Scaling** off at any time in **BLE & CP Curve Lab**.

### Trainer Difficulty, Smoothing & Virtual Gearing
- **Trainer Difficulty (0%–100%)**: Scales how strongly steep climbs feel on your FTMS trainer without changing your in-game speed for a given wattage. Lowering it acts like putting a wider climbing cassette on your bike.
- **Power Smoothing (1s / 3s)**: Choose snappy 1-second readings or smoother 3-second rolling wattage.
- **Virtual Drivetrain Gearing**: Enter your physical bike's **Max Chainring** (default `50T`) and **Min Cog** (default `11T`). The simulator compares your top gear to a WorldTour pro setup for the current course (flat classic vs. alpine summit) and adjusts trainer resistance on fast sections so compact or 1x drivetrains don't spin out at 55+ km/h.

### Riding Without a Trainer (AI Simulation Mode)
If no Bluetooth trainer is connected, you can still play every mode:
- Use **AI Auto** to let your rider follow your tactical team orders, or switch to **Manual Wattage** in the bottom cockpit and nudge power up/down by **25W** with **`↑` / `↓`** (or click effort presets like Coast, Easy, CP, Attack, Sprint).
- Adjust simulation playback speed (**`1x`**, **`2x`**, **`4x`**, **`8x`**) in the top bar (simulation speed controls are disabled while a live BLE smart trainer is connected).

---

## In-Race Tactics & Physiology

### Slipstream Drafting & Road Surfaces
- **Stay in the Wheels**: Tucking behind another rider reduces aerodynamic drag by up to **32%** on a single wheel and up to **44%** deep inside the peloton.
- **Dynamic Draft Wake**: The draft zone spans ~8 meters on flats and climbs and stretches up to **18 meters** on fast descents. On an FTMS trainer, you will physically feel the resistance lighten when you lock into the slipstream.
- **Surfaces Matter**: Watch the route profile for **Cobbles** and **Sterrato (Gravel)** sectors — rolling resistance jumps significantly, making positioning near the front before entering a sector critical.

### Managing W' (Anaerobic Battery), Glycogen & Fueling
- **W' (Anaerobic Reserve)**: Displayed as your anaerobic battery. Any effort **above your Critical Power** drains W'.
  - W' only recharges when you pedal **below 97% of CP** — the easier you spin (especially coasting in the draft), the faster it refills.
  - Between **97% and 100% CP**, W' holds steady without recharging.
  - If W' hits `0`, your rider is forced back down to threshold until you recover.
- **Glycogen & Avoiding the Bonk**: Every kilojoule burned draws down your glycogen bar. As glycogen drops, your W' recovery slows down. If glycogen reaches **0%**, you suffer a **hunger knock (bonk)** and your power is capped at **65% CP**.
- **Gels & Feed Stations**:
  - Riders start with **1 gel** (restores **+30% glycogen** with a 45-second cooldown; press **`G`** in Simulation Mode or click the Gel button).
  - Pass through marked **Feed Stations** on longer stages to automatically top up your bidons and gels.

### Team Radio Orders, Domestique Duties & Switching Riders
- **As a Team Leader (`L1` / `L2` / `L3`)**: Direct your domestiques with keys **`1`–`4`** (or the bottom HUD buttons):
  - **`1` Pace**: Domestiques move to the front and rotate steady threshold pulls.
  - **`2` Sit In**: Teammates tuck into the wheels and conserve W'.
  - **`3` Lead Out**: High-tempo lead-out train or aggressive bridge to a group up the road.
  - **`4` Break**: Launch a teammate up the road to infiltrate or establish a breakaway.
- **As a Domestique (`DOM`)**: When you choose to ride as a domestique, you'll receive live **Directeur Sportif (DS)** radio directives tailored to your stage job (protecting a leader, pacing climbs, or launching a lead-out), complete with a target wattage meter for structured pulls.
- **Switching Riders**: Click any teammate's card in the **Team Control Sidebar** at any time to take direct control of them.

### Rotating Off, Yelling & Breakaway Cooperation
- **Rotate Off (`O`)**: When you're taking a turn on the front (in a paceline or breakaway), press **`O`** or click **Rotate Off** to swing off into the draft channel for 5 seconds so the next rider comes through.
- **Yell at the Group (`Y`)**: If riders sitting on your wheel aren't contributing, hit **`Y`** (or click **Yell**) to urge the group to share the work.
- **Breakaway Cooperation**: When you form or bridge into a small breakaway group, a cooperation banner lets you choose between **Take Pulls** (keeps Group Harmony high so the breakaway works together against the peloton) or **Sit In** (saves your energy, at the risk of lowering harmony and prompting rivals to stop pulling or attack). You can toggle your stance anytime from the HUD.

---

## Controls & Keyboard Shortcuts

| Category | Key | Action |
| :--- | :--- | :--- |
| **Playback & Audio** | `Space` | Start race (from Title Screen) / Pause & Resume |
| | `P` or `Esc` | Pause / Resume ride |
| | `M` | Mute / Unmute sound effects |
| | `L` | Toggle Live Standings & Classifications modal (races only) |
| **Team Orders (Races)** | `1` | **Pace** — Domestiques rotate threshold pulls |
| | `2` | **Sit In** — Teammates shelter in wheels & save W' |
| | `3` | **Lead Out** — High-tempo lead-out / bridge |
| | `4` | **Break** — Send a teammate into the breakaway |
| **Paceline Pace (Training)** | `1` | **Warmup / Cooldown** — Group matches your speed |
| | `2` | **Easy Z2** — Pulls at 75% CP |
| | `3` | **Tempo** — Pulls at 90% CP |
| | `4` | **Threshold** — Pulls at 100% CP |
| | `5` | **TTT** — Pulls at 115% CP |
| **Pack Dynamics** | `O` | Rotate off the front into the draft channel |
| | `Y` | Yell at the group to take a pull |
| **Elevation Profile** | `+` / `=` / `Z` | Zoom in on the course elevation map |
| | `-` / `_` / `X` | Zoom out on the course elevation map |
| | `0` | Reset elevation zoom to full course |
| **Smart Trainer Only** | `K` | Mark a **Manual Lap** in your `.FIT` recording |
| **Simulation Mode Only** | `↑` / `↓` | Increase / decrease manual target power by 25W |
| | `G` | Take an energy gel (+30% glycogen) |

> **Tip:** You can also drag the divider bar between the pixel race view and the Course Elevation Profile to resize them, or double-click the divider to reset the split.

---

## Custom GPX Routes & the Stage Race Builder

### Routes & GPX Studio
Click **Routes & GPX Studio** on the Title Screen (or **Routes** in the top bar) to manage and customize courses:
- **Import Real Routes**: Load any `.gpx` file exported from Strava, Garmin Connect, Komoot, or RideWithGPS — elevation, distance, and GPS coordinates are automatically smoothed and segmented.
- **Edit Surfaces & Laps**: Paint custom **Tarmac**, **Cobbles**, or **Sterrato** sectors onto any route, repeat circuits with lap counts, and set the visual scenery theme.
- **Feed Stations**: Click **Auto-Add Feed Stations** (calculated automatically from expected peloton duration — roughly every 45 minutes of racing) or click the elevation chart to place custom feed zones.
- **Shareable `.json` Routes**: Export any edited course as a portable `.json` file (keeping all custom surfaces, feed zones, and GPS coordinates) and import it on another machine.

### Stage Race Editor (Custom Tours)
Open **Stage Race** from the Title Screen to pick an official preset tour or build your own from scratch:
- **Create From Scratch**: Click **`+ New Tour`** (or choose **+ Create New Tour...** from the Tour selector dropdown) to start a blank custom tour, then add any built-in route or import `.gpx` files directly as stages.
- **KOM & Sprint Banners**: Click **Auto-Detect KOM & Sprints** or click directly on a stage's elevation profile to place categorized KOM summits (`HC`–`Cat 4`), Intermediate Sprints, and Feed Stations, and choose whether the finish awards Sprint or KOM points.
- **Local Save & Export**: Custom tours are saved locally and automatically appear in the Tour dropdown. You can also export an entire multi-stage tour (all stages, surfaces, banners, and GPS data) as a single `.json` file to share or back up.

---

## Race History, Palmares & FIT Export

### Race History & Palmares
Open **Race History** from the Title Screen to review your smart-trainer racing career:
- **Automatic Logging**: Completed **Single Races** and **Stage Races** ridden on a connected smart trainer are logged automatically (Training Rides and AI Simulation sessions are excluded so your real trainer palmares stay authentic).
- **Career Overview**: Browse your Career Palmares (wins, podiums, distance, vertical meters climbed, best Normalized Power), unlock achievements in the **Trophy Cabinet**, compare **Course Personal Records (PRs)**, and inspect full stage results.
- **JSON Backup**: Export your entire Race History to a local `.json` backup file and import/merge it anytime.

### `.FIT` Activity Export & Crash Recovery
Whenever you ride with a connected Bluetooth smart trainer or power meter, **Chasse Patate** automatically records a Garmin-compliant `.FIT` virtual cycling activity:
- **Recorded Data**: 1-second power, cadence, speed, distance, elevation, grade, GPS coordinates from the course GPX, heart rate (when an HRM is paired), plus any **Manual Laps** you triggered with **`K`**.
- **Upload Anywhere**: At the finish line (or when ending a ride early), click **Download `.FIT`** to save the file and upload it directly to **Strava**, **Garmin Connect**, **TrainingPeaks**, or **Intervals.icu**.
- **Automatic Crash Recovery**: Your in-progress `.FIT` session is periodically backed up locally. If your browser or computer restarts mid-ride, open **Continue Ride** on the Title Screen to download and recover your recorded `.FIT` file.

### Google Drive Cloud Save & Cross-Device Sync
Click **Sign in with Google** on the Title Screen (or inside **Continue Ride**) to sync your progress across devices:
- **Private App Data Storage**: Your cloud save (`chasse-patate-cloud-save.json`) is stored inside your own Google Drive's hidden **`appDataFolder`** — zero player data is hosted on any developer server, and the app cannot access any of your personal Google Drive files.
- **Complete Career Bundle**: Syncs your active Men's and Women's Stage Races, saved Single and Training Rides, Trainer Race History, custom GPX routes, custom tours, and CP Curve profile.
- **Conflict Protection & Merge**: If you play on two different devices, the **Google Drive Cloud Save** modal compares both versions side by side so you can **Merge Both**, **Load from Drive**, or **Upload This Device** with explicit confirmation.

