# GPX Smart Naming, Summit Finish Metadata & Peloton Accordion Cushion Plan

Enriches every imported and built-in GPX course with automatic start-town and finish-town or mountain-pass/summit naming, highlights summit finishes and Start-to-Finish geography across course cards, and eliminates peloton accordion shockwaves using smooth acceleration/deceleration damping paired with subtle half-wheel lateral shock absorption.

## User Review & Critical Decisions

> [!IMPORTANT]
> All four feature choices below were confirmed during Phase 1 clarification and govern this implementation:

- **Place Lookup Strategy**: **OpenStreetMap lookup with GPX fallback** — query OpenStreetMap reverse geocoding and Overpass mountain pass/peak endpoints with `localStorage` caching and polite rate limiting, falling back seamlessly to GPX `<wpt>` waypoints, track metadata, and sanitized filenames whenever offline or rate-limited.
- **Route Naming Scope**: **Both newly imported GPX and built-in routes** — apply `Stage X - [Race Name] - [Start]-[Finish]` (stage races) and `Classic - [Start]-[Finish]` (one-day courses) consistently across uploaded GPX files, GitHub GPX imports, built-in official GPX stages, sample GPX tracks, and Stage Race presets.
- **Course Card Highlights**: Display **Start and finish place names on cards** alongside clear **Highlight summit or mountain pass finishes** indicators across the stage directory, route builder, and stage race editor.
- **Peloton Shock Absorption**: **Smooth accel/decel caps plus half-wheel lateral cushion** — eliminate multi-wheel accordion ripples by softening single-file braking/surging gains while letting riders step sideways up to a half-wheel overlap cushion when closing on a slowing rider ahead.

---

## 1. Overview & Core Concept

- **What It Does**:
  1. **Automatic GPX Place & Summit Identification**: Extracts start `(lat, lon)` and finish `(lat, lon, ele)` coordinates from GPX tracks, resolves the nearest town for the start and nearest town or mountain pass/summit for the finish via OpenStreetMap (with cached coordinate lookups and instant synchronous GPX/filename fallback), detects whether the route belongs to a multi-stage race or a one-day classic, and formats clean standardized names.
  2. **Unified Course & Stage Geography**: Upgrades all built-in official GPX courses, sample climbs, and Tour de Kyushu / Tour de France Femmes presets with verified start/finish place metadata and summit-finish flags so every card displays crisp route geography and summit/mountain-pass callouts without cluttering the retro cream-and-amber chrome.
  3. **Peloton Half-Wheel Shock Absorption**: Prevents localized speed ripples at the front of the bunch from amplifying down the pack by capping rapid acceleration/deceleration transients, dampening target wheel speed references across the immediate pack ahead, and letting closing riders ease gently half a wheel to either side instead of hard-braking in single file.
- **Target Audience**: Players importing real-world WorldTour GPX files from GitHub or disk, building multi-stage tours, and managing tight pelotons at `1X–8X` simulation speed.
- **Key Value**: Routes become immediately scannable by real geography and summit finishes without manual renaming, while pelotons flow visibly like real pro packs absorbing tiny speed checks gracefully instead of concertina-ing.

---

## 2. User Experience & Visual Design

### Key User Flows

1. **GPX Import & Auto-Naming Flow (GitHub Catalog, Drag-and-Drop Upload, or Raw Paste)**
   - When a GPX track loads, the parser synchronously reads its first and last trackpoints, elevation profile, waypoints, and folder/filename hints, immediately producing an initial formatted name (`Stage X - [Race Name] - [Start]-[Finish]` or `Classic - [Start]-[Finish]`) plus any GPX-derived summit indicator so the editor opens with zero blocking latency.
   - Simultaneously, a background OpenStreetMap enrichment pass checks a rounded-coordinate local cache and, if uncached, issues polite queued Overpass mountain-pass/peak + Nominatim town lookups. As refined place names arrive, the stage title updates automatically unless the player has already manually edited the title field, with a subtle loading/refresh control to re-resolve or switch between Classic vs. Stage formatting.
2. **Stage Directory & Stage Race Editor Scanning Flow**
   - Every course card in the Stage Directory, Route Editor, and Stage Race Editor renders **Start → Finish place names** as crisp, unboxed typographic metadata beneath the route title, keeping the card leading cleanly with the stage name.
   - Courses finishing atop a classified climb, mountain pass, or sustained uphill gradient display a clean inline **Summit Finish** or **Mountain Pass** emphasis indicator paired with summit elevation (e.g., `Summit Finish · Col de la Madeleine · 2,000m`), avoiding boxed badge clutter.
3. **Peloton Pack Motion Flow**
   - When riders ahead ease off slightly into corners, crests, or rolling terrain gradients, trailing riders no longer stomp the brakes or rubber-band sharply backward. Instead, followers feather watts under tighter accel/decel caps and step softly onto a staggered half-wheel cushion beside open air—remaining inside slipstream draft protection while visibly fanning and re-absorbing slack like a real pro peloton.

### Visual Identity & Theme

- **Aesthetic Direction**: Continues VeloPixel's retro Kairosoft-inspired cycling management canvas — warm cream cards (`#fff8e7` / `#ffffff`), crisp espresso ink (`#451a03`), emerald stage-action CTAs, and clean monospace telemetry.
- **Zero-Pill Metadata Discipline**: Start-to-finish place lines and mountain-pass/summit finish callouts are rendered as clean, unboxed inline typography (`StartTown → FinishTown · 1,430m Pass`) using bold amber/stone contrast weights and typographic separators (`·`, `→`) rather than pill capsules or nested badge chips.
- **Typography & Numeric Alignment**: Uses the existing pixel display font for modal headers/route titles and tabular monospace numerals for distances, ascent, gradients, and summit elevations.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Client-Side Cached OSM Queue with Instant GPX Fallback**
  - *Chosen Approach*: Combine an asynchronous, serialized OpenStreetMap lookup queue (checking Overpass `natural=peak` / `highway=mountain_pass` around the finish point when the final kilometers climb or end at altitude, plus Nominatim reverse geocoding at zoom `10–14` for towns/villages) with coordinate caching in `localStorage` (`~0.01°` key precision) and instant synchronous GPX waypoint/title parsing fallback.
  - *Why*: Nominatim's public policy strictly limits traffic to `<= 1 req/s`, and users may import routes offline or in rapid succession. Synchronous GPX fallback guarantees instant UI feedback while polite queued OSM enrichment refines exact town and mountain-pass names silently.
  - *Alternatives Considered*: Blocking modal opens on live network requests would freeze GPX imports whenever OpenStreetMap is slow or throttled.

- **Decision 2: Pre-Enriched Built-In Routes + Coordinate Capture on All GPX Paths**
  - *Chosen Approach*: Extend the `CourseRoute` data model with optional geographic metadata (`startLocation`, `finishLocation`, `finishFeature`, `finishElevationM`, `isSummitFinish`, `raceClassification`, `stageNumber`, `raceSeriesName`, `startCoord`, `finishCoord`), pre-populate all six built-in official GPX courses, sample climbs, and official Kyushu / TDFF preset stages with verified geography and formatted titles, and preserve coordinates during future GPX parsing and compaction.
  - *Why*: Pre-compacted built-in routes currently strip raw latitude/longitude points to keep bundle size lean. Storing compact start/finish metadata and coordinates on the route object gives built-in and newly imported routes identical fidelity without re-inflating point arrays.
  - *Alternatives Considered*: Keeping thousands of raw lat/lon trackpoints in saved storage would bloat `localStorage` quotas.

- **Decision 3: Early Staggered Half-Wheel Cushion + Rate-Limited Accel/Decel Damping**
  - *Chosen Approach*: Tune follower longitudinal control in two coupled layers:
    1. **Pack-Damped Velocity & Tighter Accel/Decel Caps**: Replace high-gain instant wheel tracking (`kv = 1.25`, `kp = 0.28`, abrupt `-1.5 m/s²` clamp) with smoother speed-matching gains, blended leader velocity (moderating transient single-frame dips ahead), and realistic road-cycling accel/decel rate limits inside the drafting pocket so braking ripples attenuate down the chain instead of amplifying.
    2. **Proactive Half-Wheel Lateral Cushion**: When a drafting rider closes gently inside the compression buffer (`1.90m–3.10m`) with relative closing speed ahead, instead of cutting wattage harshly behind a single center rail, allow a controlled `±0.20–0.32` lane cushion step into unobstructed adjacent road space—preserving aerodynamic drafting coverage (`laneDiff <= 0.35`) while absorbing longitudinal compression cleanly with hysteresis before gliding back inline once gaps stabilize.
  - *Why*: Real pro riders protect their front wheel and maintain pack momentum by overlapping subtly beside slowing wheels rather than braking linearly in single file; mathematically, lateral compliance converts longitudinal compression waves into harmless staggered width.
  - *Alternatives Considered*: Increasing purely longitudinal braking strength only worsens the accordion whip effect at the tail of large groups (`10–25` riders).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌────────────────────────────────────────────────────────────────────────────┐
│                   GPX LOCATION & SMART NAMING PIPELINE                     │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
          ┌───────────────────────────┴───────────────────────────┐
          ▼                                                       ▼
┌──────────────────────────────────────┐   ┌─────────────────────────────────┐
│ SYNC PARSE & COURSE CLASSIFICATION   │   │ ASYNC OSM ENRICHMENT QUEUE      │
│ - Extracts start/finish (lat, lon)   │   │ - 0.01° localStorage place cache│
│ - Reads GPX <wpt>/<name>/<desc> &    │   │ - 1.1s serialized rate limiter  │
│   GitHub folder/filename cues        │   │ - Overpass peak/pass finish scan│
│ - Detects Stage Race vs Classic      │   │ - Nominatim town reverse lookup │
│ - Detects Summit / Pass finish grade │   │ - Auto-updates title unless     │
└──────────────────┬───────────────────┘   │   manually edited by player     │
                   │                       └────────────────┬────────────────┘
                   └──────────────────┬─────────────────────┘
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ COURSE & STAGE SURFACES (Built-In + Saved + Stage Race Editor)             │
│ - Canonical Name: "Stage X - Race - Start-Finish" or "Classic - Start-Fin" │
│ - Clean Typographic Geography: Start Town → Finish Town / Summit Pass      │
│ - Summit Finish Highlight + Altitude Readout when ending atop climb/pass   │
└────────────────────────────────────────────────────────────────────────────┘

┌────────────────────────────────────────────────────────────────────────────┐
│              PELOTON SHOCK-ABSORPTION & HALF-WHEEL CUSHION                 │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
          ┌───────────────────────────┴───────────────────────────┐
          ▼                                                       ▼
┌──────────────────────────────────────┐   ┌─────────────────────────────────┐
│ SMOOTH FOLLOW CONTROLLER             │   │ HALF-WHEEL LATERAL CUSHION      │
│ - Pack-smoothed leader speed ref     │   │ - Early buffer check (1.9–3.1m) │
│ - Calibrated kv/kp & bounded decel   │   │ - Steps ±0.20..0.32 into open   │
│   inside drafting pocket (zero slam) │   │   side pocket on gentle closure  │
│ - Widened in-pocket lane tolerance   │   │ - Maintains slipstream draft    │
│   (<= 0.35) so half-wheel keeps draft│   │ - Smooth hysteresis re-centering│
└──────────────────────────────────────┘   └─────────────────────────────────┘
```

### Data Model & Naming Rules

- **Extended Route & Stage Geography**: `CourseRoute` and `StageRaceStage` store optional `startLocation`, `finishLocation`, `finishFeature`, `finishElevationM`, `isSummitFinish`, `raceClassification` (`'stage-race' | 'classic'`), `stageNumber`, `raceSeriesName`, and lightweight `startCoord` / `finishCoord` `{ lat, lon }` pairs.
- **Canonical Naming Formatter**:
  - Multi-stage detection triggers from GitHub folder context (`TDFF26`, `TDF 26`, `Giro`, `Vuelta`, `Tour de ...`), explicit `Stage N` / `Etape N` patterns in metadata or filenames, or explicit stage-race context: produces `Stage {N} - {Race Name} - {Start}-{Finish}`.
  - One-day / standalone classics produce `Classic - {Start}-{Finish}` (retaining or surfacing any distinguishing race label in the subtitle/description).
  - Summit/mountain pass precedence at finish: if the course finishes on a summit (final climb elevation peak within last 2 km, net climb grade `>= 3%` into finish, or categorized final ascent) and an OSM mountain pass/peak (`Col ...`, `Passo ...`, `Mont ...`, `Alto ...`, named peak/pass within proximity) or summit GPX waypoint exists, `[Finish]` resolves to that mountain pass/summit name and sets `isSummitFinish = true` with elevation readout.
- **Cache Persistence Safety**: Saved routes retain their location metadata across compaction and `localStorage` serialization, and existing built-in route IDs (`gpx-arctic-s1`, `gpx-flandrien`, etc.) remain unchanged so saved references and tour states never break.

### Peloton Cushion Integration & Invariants

- **Half-Wheel Cushion Envelope**:
  - When a follower closes on a center/corridor leader ahead within `1.95m–3.10m` with closing speed `> 0.12 m/s`, the lane controller picks a subtle, collision-free lateral step (`±0.24` to `±0.32` relative to the leader's lane) rather than waiting for tight `< 1.85m` overlap.
  - Because drafting proximity checks allow half-wheel offsets (`laneDiff <= 0.35`) when longitudinally tucked behind a wheel ahead, riders stepping slightly sideways to absorb a speed check keep their drafting benefit without triggering false isolated wind penalties.
  - As soon as gaps re-open cleanly above `3.2m` and relative speed stabilizes, riders merge back smoothly toward the primary drafting line under occupancy gating.
- **Verification Invariants**:
  - Location formatter unit tests validate Stage vs. Classic parsing, GPX fallback extraction, summit-finish elevation detection, and Nominatim/Overpass response normalization with mocked network responses (no live HTTP dependency in tests).
  - Peloton accordion soak tests simulate a multi-rider peloton encountering deliberate speed surges and gentle checks at the front, verifying bounded per-rider acceleration/speed ripple across the tail (no amplifying concertina waves), preserved drafting benefits during half-wheel overlaps, and zero backward position teleports.
