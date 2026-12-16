# Dense Cities, Regional Architecture, Skyline Towers & Urban Boulevards

Transform urban stages (such as the Tour de France Paris Champs-Élysées finale, Philly Cycling Classic, and town passages on classic/Grand Tour stages) from sparse, grassy villages into rich, continuous cityscapes—with dense streetwalls, regional architecture, distant skyline towers, raised concrete sidewalks and paved city blocks, and rhythmic tree-lined boulevards and lush city parks—while keeping 60fps performance with 144+ riders.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All three visual direction choices from your answers are locked into this plan. Please review the design below and approve when you're ready for us to build.

- **Confirmed Decision 1 — Regional Architecture & Skyline**: Major European cities (Paris, Milan, Brussels, Liège) feature classic 5–7 story Haussmann/stone avenue mid-rises with mansard roofs and cornices lining the streetwall, backed by modern glass-and-concrete skyline towers (`45–110m`) further off the avenue (e.g., La Défense / Montparnasse silhouettes). Dense North American and East Asian metros shift toward taller stepped high-rises (`45–130m`) with steel-and-glass curtain walls, while towns and villages scale down naturally to 2–4 story stone/brick townhouses and cottages.
- **Confirmed Decision 2 — Raised Sidewalks & Paved Concrete City Blocks**: In towns and cities, roadside verges transition cleanly into raised granite curbs with warm-grey concrete/limestone sidewalks, and urban ground cover behind the streetwall shifts from meadow grass to light paved concrete and courtyard plazas—while explicitly preserving vibrant green grass inside mapped parks and gardens (such as the Jardin des Tuileries and Champs-Élysées gardens).
- **Confirmed Decision 3 — Rhythmic Boulevard Tree Rows & Lush City Parks**: City avenues feature evenly spaced deciduous plane/linden/maple boulevard trees planted along the sidewalk line (replacing out-of-place alpine conifers), complemented by dense multi-age park groves and hedges inside urban parks and plazas.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces the current sparse 2-shape cottage spawner and all-grass city ground cover with an OSM-aware, intensity-scaled urban environment system. Along every slice of a route, the renderer computes a smooth **urban intensity** (`0.0` rural → `0.35` village → `0.65` town → `1.0` dense city) and **height profile** from OpenFreeMap building footprints, `render_height` metadata, landuse polygons, and a reliable city-biome fallback (so stages like Paris always look dense even offline or before vector tiles finish streaming).
- **Target Audience / Persona**: Cyclists racing or training in 3D view on city circuits, Grand Tour urban finales, and European classics passing through dense towns and city centers.
- **Key Value**: Solves why Paris (`Stage 10 - Tour de France - Paris`) previously appeared nearly empty and rural—because routes without explicit `urbanZones` fell back to a 360m rural cottage spacing, building counts were tightly capped, heights were clamped to 16m, and city terrain stayed dark green grass.

---

## 2. User Experience & Visual Design

### Key User Flows
1. **Immediate Dense Launch (Zero Pop-In Delay)**: Launching `Stage 10 - Tour de France - Paris` (or any city circuit) immediately renders dense Parisian streetwalls, raised sidewalks, concrete urban blocks, boulevard tree rows, and distant skyline towers using the route's city profile—never showing an empty grassy field while tiles stream.
2. **Live OpenFreeMap Enrichment**: When OpenFreeMap vector tiles finish loading, real building footprints, heights, city landuse zones, and park boundaries seamlessly refine building placement, open up real parks (like the Tuileries / Champs-Élysées gardens) with lush grass and trees, and scale town centers automatically on mixed rural/urban stages (e.g., Liège-Bastogne-Liège, Paris-Roubaix, Philly Classic).
3. **Multi-Leg Circuit Safety**: On divided avenues and out-and-back boulevards like the Champs-Élysées (where the return carriageway runs parallel just ~20–40m to the left), every building, sidewalk curb, and boulevard tree checks clearance against **all** nearby legs of the course spline—so structures never intrude onto the opposite carriageway or clip across turnaround bulbs.

### Visual Identity & Theme
- **Aesthetic Direction**: Stylized low-poly architectural realism matching the existing GameCube/modern cycling broadcast look—clean crisp silhouettes, flat-shaded stone/masonry/glass facets, subtle canvas-generated window grids and cornices, and full atmospheric fog parity so distant towers recede naturally into the sky haze.
- **Architectural Archetypes (Composite Multi-Part Instanced Geometry)**:
  - **European Haussmann / Classic Mid-Rise (`14–28m`)**: Ground-floor arched storefront/stone plinth, cream-limestone or warm plaster facade with dark shuttered window rhythm, decorative cornice band, and slate-blue mansard or pitched hip roof with dormers.
  - **Townhouse / Narrow Rowhouse (`7–15m`)**: Tighter proportions for towns and historic European centers (brick, ochre, warm limestone, terracotta/slate roofs) packed cleanly side-by-side.
  - **Modern Commercial Mid-Rise (`18–38m`)**: Stepped concrete-and-glass office/apartment blocks with horizontal spandrel bands and rooftop mechanical penthouses.
  - **Skyline High-Rise Tower (`45–130m`)**: Tapered or setback glass-and-steel towers placed in the mid-to-far urban band (`55–320m` from the road) with reflective cool-blue/slate curtain-wall facade textures, illuminated warm window accents, and rooftop spires/crowns.
  - **Rural Cottage / Barn (`5–9m`)**: Retained exclusively for rural countryside and mountain villages (`urbanIntensity < 0.35`).
- **Color Palette & Ground Materiality**:
  - *Sidewalks & Curbs*: Cool granite curb face (`#8a9096`) stepping up `~0.16m` from the tarmac edge into warm Parisian limestone/concrete paving (`#b8b5ac` to `#a7a8aa`) with subtle stone slab seam lines.
  - *Urban Ground Cover*: Blended concrete/asphalt block tint (`#888a8c`–`#9c9a94`) with subtle courtyard variation across built-up `town` zones, transitioning smoothly back to vibrant park meadow green (`#548644`) inside mapped `park` polygons and rural outskirts.
  - *Boulevard Trees*: Pure deciduous broadleaf canopy greens (plane/linden/maple hues, zero alpine pines on city avenues) planted cleanly in sidewalk tree-wells every `16–22m` where width permits.
- **Roadside Urban Details**: In urban zones, sparse rural grass tufts, boulders, and wooden pasture fences are replaced by crisp city streetlamps, bollards/barriers, planters, and denser race-day crowds lining the sidewalks.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Hybrid Real-OSM + Procedural Streetwall & Skyline Layering**
  - *Chosen Approach*: Use OpenFreeMap building footprints and `render_height` data as the primary spatial truth (raising the extraction budget and lifting the 16m height clamp), AND automatically fill gaps along high-intensity urban corridors with tightly aligned procedural streetwall facades plus a mid/far-band skyline tower ring.
  - *Why*: Real vector tiles on wide avenues like the Champs-Élysées often have buildings set 25–45m back behind wide sidewalks/gardens or omit height attributes, while offline/fallback sessions previously had zero city buildings if `urbanZones` was unset. Combining real footprints with density-guided streetwall infill guarantees rich, unmistakable cities 100% of the time.
  - *Alternatives Considered*: Pure OSM-only buildings (fails offline and leaves huge gaps when routes lack cached tiles); pure procedural buildings (loses real park openings and accurate town boundaries on rural stages).

- **Decision 2 — Sidewalk Mesh Transformation vs. Separate Floating Sidewalk Ribbons**
  - *Chosen Approach*: Upgrade the existing roadside verge apron geometry to morph smoothly into a raised granite curb + flat concrete sidewalk strip wherever `urbanIntensity >= 0.4` (and no steep switchback retaining wall is active), using vertex colors and a dedicated paved-verge material/texture transition.
  - *Why*: Adds zero extra draw calls, automatically inherits every junction cutout, crossing suppression, and parallel-leg clipping rule already battle-tested for switchbacks, and guarantees zero Z-fighting against the asphalt.
  - *Alternatives Considered*: Spawning separate instanced sidewalk slabs (high draw-call/instance overhead and prone to gaps or overlap on curved boulevards and parallel return legs).

- **Decision 3 — Regional Architectural Profiling via Route Coordinates & Biome**
  - *Chosen Approach*: Derive regional city style (`european-classic`, `north-american-metro`, `east-asian-metro`, `mediterranean-town`) automatically from the route's GPS latitude/longitude and biome, tuning building silhouette mix, facade palettes, and skyline tower heights accordingly.
  - *Why*: Paris and Brussels naturally read as Haussmann/European avenues with distant towers, while Philadelphia or Tokyo stages display higher-density modern towers without requiring per-route manual configuration.
  - *Alternatives Considered*: One-size-fits-all skyscraper grid (would make Paris or Milan feel out of place with skyscrapers directly overhanging historic cobbled boulevards).

- **Decision 4 — 60fps Instancing & Strict Guardrails**
  - *Chosen Approach*: Pack every architectural archetype (primary masonry/glass body + secondary roof/cornice/crown accent) into pooled `THREE.InstancedMesh` slots with procedural `CanvasTexture` facade atlases (`SRGBColorSpace`, full anisotropy, `fog: true`), zero per-frame allocations, and strict teardown `.dispose()`. Zero changes to physics, drafting, AI, physiology, Bluetooth, or 2D renderers.
  - *Why*: Even adding 6–8× more visible city buildings and skyline towers costs only a handful of extra GPU instanced draw calls, keeping frame times locked at 60fps alongside 144+ riders.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    Course & Geo Inputs (GPX / Biome)                    │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  OpenFreeMap Vector Parser & Urban Profile Evaluator                    │
│  • Reads building footprints + render_height, landuse, & park polygons  │
│  • Computes smooth per-20m-slice urbanIntensity (0..1) & maxHeightM     │
│  • Provides city-biome / urbanZones fallback when offline or streaming  │
│  • Infers regional style (European Classic / US Metro / East Asian)     │
└───────┬───────────────────────┬───────────────────────┬─────────────────┘
        │                       │                       │
        ▼                       ▼                       ▼
┌───────────────────┐ ┌───────────────────────┐ ┌─────────────────────────┐
│ Road & Sidewalk   │ │ Urban Terrain Ground  │ │ Urban Geometry Library  │
│ Ribbon Builder    │ │ Cover & Park Masking  │ │ (Composite Archetypes)  │
│ • Raised granite  │ │ • Concrete/paved      │ │ • Haussmann Mid-Rise    │
│   curb + concrete │ │   city block shading  │ │ • Historic Townhouse    │
│   sidewalk in     │ │ • Preserves green     │ │ • Commercial Mid-Rise   │
│   urban slices    │ │   grass inside parks  │ │ • Setback Glass Tower   │
│ • Respects dual   │ │ • Smooth rural blend  │ │ • Procedural Facade     │
│   circuit legs    │ │                       │ │   Canvas Atlases        │
└─────────┬─────────┘ └───────────┬───────────┘ └────────────┬────────────┘
          │                       │                          │
          └───────────────────────┼──────────────────────────┘
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│  Instanced Scenery & Roadside Clutter Streaming Engine                  │
│  • Multi-band building placement:                                       │
│      - Band 1 (12–42m): Continuous streetwall & real OSM footprints     │
│      - Band 2 (45–140m): Mid-rise urban blocks & courtyard infill       │
│      - Band 3 (90–340m): Distant skyline tower clusters (45–130m tall)  │
│  • Strict multi-leg spline clearance & overlap grid (zero road clipping)│
│  • Rhythmic deciduous boulevard tree avenues + dense park groves        │
│  • Urban clutter swap (more streetlamps/planters, suppressed wild weeds)│
└─────────────────────────────────────────────────────────────────────────┘
```

### Data Model & State
- **Per-Slice Urban Profile**: Compact typed arrays (`Float32Array`) sampled every `20m` along the course spline storing smoothed `urbanIntensity` (`0.0–1.0`), `urbanMaxHeightM`, and `isParkZone` flags—sampled in `O(1)` time during road, terrain, scenery, and clutter builds with zero heap allocations.
- **Expanded OSM Building Extraction**: Raises the vector building budget (from 2,400 to ~7,500 footprints across dense corridors), retains true `render_height` values up to `140m` (instead of clamping at `16m`), and tags each footprint with its height tier so tall real-world landmarks map automatically to high-rise tower geometry.
- **Multi-Leg Clearance & Occupancy Grid**: Every procedural streetwall, urban block, skyline tower, and boulevard tree validates minimum clearance against *all* course spline segments via the spatial hash (`queryNearestRoad` + turnaround/junction exclusion) AND checks a fine-grained spatial occupancy grid so buildings never overlap each other or block parallel return lanes (such as the dual carriageways of the Champs-Élysées).

### Verification Plan
- **Automated Unit Tests**: Add deterministic tests auditing `Stage 10 - Tour de France - Paris` (both fallback and OSM-enriched paths) and a rural alpine stage to verify:
  - High building count and dense streetwall continuity on Paris (with real tall skyline towers `>= 45m`), while rural alpine stages stay natural and uncluttered.
  - Zero buildings or boulevard trees encroaching onto any parallel return leg of the Champs-Élysées circuit.
  - Urban concrete ground cover activates in built-up city blocks while park cells remain green, and deciduous boulevard trees populate city avenues without alpine pines.
  - Clean resource disposal and zero regressions across all existing 31 terrain/road/switchback/climate tests.
- **Live Browser Check**: Verify `Stage 10 - Tour de France - Paris` in headless Chromium with zero console errors, confirming the transformed Champs-Élysées cityscape visually.
