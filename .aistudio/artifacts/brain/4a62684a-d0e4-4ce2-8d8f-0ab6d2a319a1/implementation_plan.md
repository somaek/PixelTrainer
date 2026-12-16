# Arid Desert Scrubland, Irrigated Yard Trees & Full Satellite Terrain Default

This update transforms arid and semi-arid courses like Sedona into open desert scrubland dominated by layered bushes and rare pockets of low gnarled junipers, while keeping watered shade trees clustered around homes, yards, and towns. It also makes Full Satellite imagery the default terrain mode with subtle plowed farmland row detail layered cleanly on top.

## User Review & Critical Decisions

> [!IMPORTANT]
> The plan below incorporates all three design choices confirmed during clarification. Review the approach and approve to proceed with implementation.

- **Confirmed Decision 1 — Arid & Semi-Arid Wilderness Vegetation**: Open desert and semi-arid land switches predominantly to multi-scale desert shrubs, sagebrush, and bushes, with only rare, compact scrubby junipers appearing in localized pockets instead of tall umbrella tree groves.
- **Confirmed Decision 2 — Watered Trees Around Settlements**: In arid zones, lush shade trees bypass the wild desert tree cutoff and cluster tightly around real-world buildings, rural homes, yards, and town centers to reflect irrigated landscaping.
- **Confirmed Decision 3 — Full Satellite Default Mode**: Full Satellite imagery becomes the default terrain rendering mode across every course, retaining subtle procedural farmland row and ground micro-grain detail on top while keeping Blended and Vertex modes available via the existing terrain toggle key.

---

## 1. Overview & Core Concept

- **What It Does**:
  - Introduces an **Aridity Tree Cutoff** driven by each route's local climate moisture index so dry desert and semi-arid regions (like Sedona's AZ-179 corridor) naturally shed dense tall canopies in favor of open red-rock vistas carpeted in creosote, sagebrush, chaparral bushes, bunchgrass, and occasional gnarled juniper pockets.
  - Adds an **Irrigated Settlement & Yard Tree Pass** that detects nearby buildings, desert ranches, yards, and towns and clusters watered shade trees snugly around those structures, creating realistic green oases around human habitation even in bone-dry climates.
  - Promotes **Full Satellite Terrain** to the default visual mode so real-world ground textures, desert red-rock striations, and satellite field boundaries shine immediately on launch, enhanced with subtle procedural plowed-row farmland detail near the road.
- **Target Audience / Persona**: Players racing real-world GPX routes and curated classics who want each region's roadside ecology and ground surface to look immediately recognizable compared to real-world Street View and satellite imagery.
- **Key Value**: Eliminates the distracting "savanna forest" look on desert courses, brings realistic desert scrubland and watered neighborhood contrast to arid stages, and makes the strongest satellite + farmland visual presentation the out-of-the-box default.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Launching an Arid Course (e.g., Classic - Sedona)**: The race opens directly in Full Satellite terrain mode under the crisp blue sky. Along open stretches of highway, riders roll past sweeping red-rock slopes, sandy washes, dry bunchgrass, abundant low-to-medium olive-sage and creosote shrubs, and only occasional short, gnarled juniper pockets tucked into draws or rocky benches—opening up unobstructed views of the desert mesas and horizon.
  2. **Passing Desert Homes, Ranches & Towns**: Whenever the route approaches real-world buildings, roadside yards, or town blocks inside an arid zone, compact clusters of watered broadleaf and evergreen shade trees appear right beside the houses, driveways, and town parks, clearly distinguishing inhabited oases from wild desert.
  3. **Riding Farmland & Northern Classics in Full Satellite Mode**: On European countryside and northern classics stages, Full Satellite imagery renders real field patchwork across the valley while subtle procedural plowed-row furrows and crop micro-grain blend smoothly over detected farmland parcels near the road.
  4. **Switching Terrain Modes**: Pressing the existing terrain view toggle key (`M`) cycles cleanly starting from **Full Satellite** → **Blended** → **Vertex** → **Full Satellite**, preserving full user control.

- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Sun-baked, grounded regional realism—pairing crisp real-world satellite terrain and clear daylight skies with low-poly vegetation silhouettes proportioned accurately to their true climate zone.
  - *Color Palette & Mood*:
    - Wild desert scrubland shifts toward sun-bleached sage, dusty olive-green, muted creosote, warm dry ochre bunchgrass, and satellite-tinted sandstone boulders so vegetation sits naturally on red-earth and tan desert tiles.
    - Irrigated yard and town shade trees use slightly richer, healthier greens than wild scrub to subtly signal watered landscaping without clashing against the satellite imagery.
    - Existing dark tactical HUD chrome and typography remain unchanged so the environmental improvements stay front and center.
  - *Spatial Composition & Horizon Presence*: Removing tall flat-top umbrella canopies from open arid corridors dramatically lowers the roadside silhouette height, restoring wide sky-to-mesa sightlines that match desert highway Street View while filling the near-road verge and mid-slopes with rich, varied bush density.

- **Interactive Feedback & Motion**:
  - Terrain mode switching via `M` continues to update immediately without reloading the course.
  - Instanced desert shrubs, rare juniper pockets, and irrigated building-edge trees stream seamlessly in sliding road slices with zero stutter or frame-rate regression.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Strict Climate Aridity Cutoff + Dry-Forest Scrub Override**
  - *Chosen Approach*: Lower the wild-tree allowance sharply across both arid (`I < 12`) and semi-arid (`12 ≤ I < 20`, such as Sedona) climate bands, remove the artificial minimum roadside tree floor that previously forced trees onto desert corridors, and treat OpenStreetMap `wood`/`forest` polygons inside arid and semi-arid climates as pinyon-juniper scrubland (mostly dense bushes + rare low juniper pockets) rather than tall closed-canopy forest.
  - *Why*: Real map data often tags vast arid national-forest lands (like Coconino National Forest around Sedona) as generic woodland polygons. Treating those polygons as tall forest caused dense tree walls along dry Arizona highways.
  - *Alternatives Considered*: Only disabling trees in hyper-arid deserts (`I < 10`)—passed over because semi-arid high deserts like Sedona (`I ≈ 14–16`) would still remain over-forested.

- **Decision 2: Low Gnarled Juniper Pockets Instead of Tall Umbrella Trees in Arid Biomes**
  - *Chosen Approach*: Remove tall, wide savanna/Mediterranean umbrella canopies from wild arid and desert pools, reserving wild desert tree spawns exclusively for sparse, localized pockets of compact, low-stature gnarled junipers/scrub trees, while reinvesting the unused roadside and midground vegetation budget into multi-scale desert bushes and splayed creosote/sage scrub.
  - *Why*: Wide umbrella crowns silhouette against the desert sky like African savanna or Italian pine groves rather than Southwestern desert scrubland. Shifting that visual budget into varied bushes and occasional low junipers matches real desert highways closely.
  - *Alternatives Considered*: Removing 100% of wild trees in semi-arid terrain—passed over because occasional small, gnarled junipers in sheltered pockets give semi-arid high desert authentic texture and depth.

- **Decision 3: Dedicated Irrigated Yard & Building-Edge Shade Tree Pass**
  - *Chosen Approach*: Add an explicit building-proximity and town-yard tree pass active in arid and semi-arid climates. Using each mapped building footprint's outer perimeter (respecting road clearance and avoiding overlapping the building footprint itself), spawn tight clusters of 1–3 watered shade trees around individual homes, ranches, and town lots, completely exempt from the wild arid tree cutoff.
  - *Why*: Currently, buildings only act as exclusion zones that push trees away. Adding a dedicated tight perimeter spawn ensures desert neighborhoods, farms, and small towns naturally feature watered shade trees right where people live.
  - *Alternatives Considered*: Only boosting trees inside large town polygons—passed over because isolated desert homes and roadside ranches outside formal town boundaries also water yard trees.

- **Decision 4: Full Satellite Terrain Default with Subtle Farmland Row Detail**
  - *Chosen Approach*: Set the initial terrain color mode to Full Satellite (`satellite`), update the `M`-key cycle order to start from Full Satellite, and keep the near-range ground micro-grain and subtle farmland furrow row shader overlay active on top of satellite imagery so plowed fields retain crisp tactile directionality close to the peloton.
  - *Why*: With satellite terrain, farmland detection, and improved ground cover now working together, Full Satellite delivers the most convincing sense of place by default, while keeping farmland furrow lines subtle avoids washing out real satellite crop patterns.
  - *Alternatives Considered*: Disabling procedural farmland rows in Full Satellite mode—passed over because the subtle near-road furrow texture adds crucial surface depth and speed cues when satellite pixels are viewed close up.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    Route Climate & Map Data Inputs                      │
│  ┌────────────────────┐  ┌─────────────────────┐  ┌──────────────────┐  │
│  │ De Martonne Aridity│  │ OSM Building, Park, │  │ Esri Satellite   │  │
│  │ Index & Biome Spec │  │ Wood & Farm Masks   │  │ Ground Sampler   │  │
│  └─────────┬──────────┘  └──────────┬──────────┘  └────────┬─────────┘  │
└────────────┼────────────────────────┼──────────────────────┼────────────┘
             │                        │                      │
             ▼                        ▼                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                  Arid Ecology & Vegetation Policy Layer                 │
│                                                                         │
│  • Wild Arid Cutoff (I < 20): suppresses tall wild trees & dry-forest   │
│    canopies; permits rare low-stature gnarled juniper pockets           │
│  • Scrub Redistribution: expands multi-scale bush & splayed scrub       │
│    density across near verges and midground hills                       │
│  • Irrigated Settlement Pass: clusters watered shade trees tightly      │
│    around mapped buildings, rural yards, and town parks                 │
└───────────────────┬────────────────────────────────────┬────────────────┘
                    │                                    │
                    ▼                                    ▼
┌────────────────────────────────────┐  ┌─────────────────────────────────┐
│   Near-Road & Midground Scenery    │  │   3D Terrain & Shader Pipeline  │
│   Instancers (Sliding Slices)      │  │                                 │
│                                    │  │  • Default mode: Full Satellite │
│  • Compact gnarled arid junipers   │  │  • Near micro-grain & subtle    │
│  • Dense sage/creosote bushes      │  │    farmland furrow overlay on   │
│  • Watered yard/town shade trees   │  │    top of satellite imagery     │
│  • Satellite-tinted rock outcrops  │  │  • 'M' key cycles:              │
│                                    │  │    Satellite → Blended → Vertex │
└────────────────────────────────────┘  └─────────────────────────────────┘
```

### Data Model & State

- **Climate Aridity Profile (per-slice / per-point)**: Evaluates local De Martonne Aridity Index (`I`) together with elevation and satellite ground-cover classification to produce separate weights for **wild tree allowance**, **juniper pocket probability**, **desert shrub/bush density**, and **dry-forest scrub dampening**.
- **Building-Edge Irrigated Anchor Set**: Derived directly from loaded OpenStreetMap building footprints and town/park areas during slice generation; computes safe perimeter offsets (outside building roofs, clear of road pavement and chute barriers) to anchor watered yard shade trees in arid zones.
- **Terrain Color Mode State**: Defaults to Full Satellite (`satellite`, shader mode `1`) across both the scene controller and terrain material uniforms, while keeping the toggle state synchronized with the keyboard handler and HUD/settings behavior.

### Interactive Component & State Mapping

- **Course Load / Region Detection**: On entering any stage or GPX route, the terrain material initializes directly into Full Satellite mode with subtle farmland row detail enabled, and the climate solver configures wild-tree vs. scrub budgets automatically from real coordinates and rainfall/temperature bands.
- **Sliding Corridor Streaming**: As the peloton advances, near-corridor clutter and midground scenery slices populate instanced buffers deterministically—placing dense low desert shrubs and occasional gnarled juniper pockets in open arid wilderness, and tightly clustered watered shade trees around mapped homes and towns.
- **Terrain Mode Toggle (`M` Key)**: Pressing `M` cycles the active terrain color mode (`satellite` → `blended` → `vertex` → `satellite`), immediately updating the terrain shader uniform without interrupting gameplay or requiring geometry rebuilds.
- **Automated & Visual Verification**: Pure ecological cutoff rules, irrigated building-proximity placement logic, and default Full Satellite mode state will be covered by unit tests, followed by live browser inspection of `Classic - Sedona` (comparing wild desert stretches and inhabited areas against the AZ-179 reference) and a farmland classic stage in Full Satellite mode.
