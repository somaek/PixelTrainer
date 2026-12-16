# Refined Urban Architecture & Small-Town Streetscapes

Upgrade the 3D urban rendering pipeline so major cities feature clean, varied flat-top skyscrapers that repeat naturally while smaller towns like Oudenaarde render as authentic, intimate small-town streets—complete with narrower raised concrete sidewalks, close-set 2–4 story rowhouses, zero skyscrapers, and greenery tucked into parks and backyards.

## User Review & Critical Decisions

> [!IMPORTANT]
> All core visual and classification preferences below were confirmed during discovery and will be applied directly upon approval.

- **Confirmed Decision 1 — Simpler Skyscraper Silhouettes**: Replace the overly distinctive multi-tiered spire tower with clean, flat-top rectangular high-rise slabs in varied proportions and architectural tones (glass curtain-wall and concrete-frame variants) so major-city skylines repeat seamlessly.
- **Confirmed Decision 2 — Major Metropolis vs. Small Town Rule**: Spawn mid-rise city avenues and distant skyscrapers only on major city stages or where real OpenStreetMap building height data confirms tall buildings (`>= 18m` mid-rises / high-rises); dense low-rise towns stay strictly at town scale.
- **Confirmed Decision 3 — Small-Town Trees & Sidewalks**: Keep narrow small-town sidewalks clear of street trees so close-set rowhouses frame the road cleanly, placing trees in mapped parks, squares, and behind the rowhouses instead.

---

## 1. Overview & Core Concept

- **What It Does**: Introduces a true settlement-tier distinction between **Major Metropolises** (Paris, Philadelphia, Tokyo, or dense tall-building OSM districts) and **Small/Medium Towns** (Oudenaarde, Flemish classics, French market towns, alpine/Mediterranean towns), while simplifying skyscraper geometry for natural visual variety at 60fps.
- **Target Audience / Persona**: Cyclists racing both grand metropolitan circuits (Champs-Élysées, major downtown crits) and historic European classics (Tour of Flanders / Oudenaarde, regional stage towns) who want immediate, believable geographic sense of place.
- **Key Value**: Eliminates out-of-place skyscrapers and Parisian 6-story blocks from historic small towns, makes town approaches feel tightly framed and immersive like real Belgian/French streets, and removes visual cloning across city skylines—all with zero frame-rate penalty and strict multi-leg road clearance.

---

## 2. User Experience & Visual Design

### Key Visual Flows

1. **Major City Avenue (e.g., Stage 10 — Paris Champs-Élysées)**:
   - Wide raised granite-curb concrete sidewalks (`~4.4m` beyond the tarmac edge) lined with rhythmic deciduous boulevard trees and lush mapped green parks.
   - Continuous 5–7 story regional limestone/commercial streetwalls framing the avenue, backed by deep mid-rise city blocks.
   - Distant skyline clusters composed of **clean flat-top rectangular towers** in varied footprints, heights, and steel-blue, silver-slate, warm-concrete, and charcoal tones—zero repeating spire silhouettes.
2. **Historic Small Town (e.g., Classic — Oudenaarde)**:
   - Immediately transitions into an intimate small-town streetscape with **narrower raised concrete sidewalks (`~2.1–2.4m`)** and crisp granite curbs.
   - **Close-set 2–4 story regional townhouses and pitched-roof rowhouses** pulled right up to the inner sidewalk edge (`~6.0–6.6m` facade line from road center), creating a cozy, authentic Flemish/European town corridor.
   - **Zero skyscrapers and zero 6-story Haussmann blocks** anywhere on the horizon.
   - Clean, tree-free narrow sidewalks with lush trees appearing in mapped town parks, squares, and behind the backyard line.
3. **Rural & Mountain Routes (e.g., Alpe d'Huez, Countryside)**:
   - Completely unchanged—gravel/grass verges, switchback stone retaining walls, pastoral fences, and natural forests remain untouched.

### Visual Identity & Material Craft

- **Skyscraper Palette & Silhouettes**: Two complementary flat-top architectural archetypes (`clean curtain-wall glass slab` and `broad modern precast-and-glass high-rise`), each built with a dark grounded plinth, crisp mullioned facade texture, slim rooftop parapet rim, and subtle low mechanical penthouse—varied in aspect ratio, 90° grid orientation, height, and subtle per-instance tinting.
- **Small-Town Streetwall Palette**: Warm brick, weathered plaster, limestone, and slate/terracotta pitched roofs matching the route's regional style, sized to human-scale `7m–13m` heights and compact `7m–11m` lot widths.
- **Ground & Sidewalk Cohesion**: Concrete paving slabs and granite curbs scale dynamically in width by settlement tier (`~2.2m` town vs. `~4.4m` city boulevard), while roadside weeds, wild grass tufts, and stray rocks remain suppressed on paved town and city streets (reappearing cleanly in mapped parks and rural stretches).

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Separate Urban Density (`urbanIntensity`) from Metropolitan Scale (`metroIntensity`)**
  - *Chosen Approach*: Track two independent, smoothly interpolated per-20m-slice signals from OpenFreeMap tiles and route metadata: `urbanIntensity` (how densely built the corridor is) and `metroIntensity` (whether the area is a true major metropolis via city-stage theme or explicit real OSM building heights `>= 18m`).
  - *Why*: Dense small towns like Oudenaarde have dozens of real OSM rowhouses within 120m of the road, which previously pushed a single density metric to `1.0` and falsely triggered Paris mid-rises and skyscrapers. Decoupling density from height/metro scale preserves high building density in small towns while locking skyscrapers and grand boulevards strictly to real cities.
  - *Alternatives Considered*: Hardcoding a city allowlist by name (fragile for user-imported GPX routes) or relying solely on explicit OSM height tags (would leave offline city stages sparse).

- **Decision 2: Two Clean Flat-Top Skyscraper Archetypes (Zero Spires)**
  - *Chosen Approach*: Replace the single stepped-spire skyscraper geometry with two minimalist, flat-top rectangular tower archetypes (slender glass curtain-wall slab + broad precast/glass commercial tower) using varied width/depth ratios and muted architectural color palettes.
  - *Why*: Simple geometric forms with varied proportions and muted facade tones read like a cohesive real-world skyline even when instanced dozens of times, adding only one instanced draw call per 2km segment and zero per-frame CPU overhead.
  - *Alternatives Considered*: Keeping a single box archetype (too uniform) or building 5+ ornate landmark towers (expensive draw calls and still visually repetitive).

- **Decision 3: Oriented Footprint Clearance for Close-Set Small-Town Rowhouses**
  - *Chosen Approach*: Compute road-facing building clearance using the building's projected half-depth perpendicular to the road spline (instead of an overly conservative bounding diagonal radius) while still verifying clearance against every leg of the course spline.
  - *Why*: A rectangular rowhouse oriented parallel to the street previously had to sit ~3 meters farther back than necessary because its diagonal radius inflated the clearance check. Projected half-depth clearance pulls small-town facades right up to the narrow `~2.2m` sidewalk edge cleanly without ever clipping tarmac or overlapping parallel circuit legs.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Data Flow Diagram

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                    OpenFreeMap Vector Tiles + Course Meta               │
│  • Building footprints + explicit height flag (render_height / levels)  │
│  • Landuse (town/residential/commercial) & Park/Water polygons          │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                   Per-20m Spline Settlement Classifier                  │
│  ┌─────────────────────────────────┬──────────────────────────────────┐ │
│  │ urbanIntensity (0.0 → 1.0)      │ metroIntensity (0.0 → 1.0)       │ │
│  │ Footprint density + town cover  │ City theme OR explicit OSM >=18m │ │
│  └───────────────┬─────────────────┴─────────────────┬────────────────┘ │
└──────────────────┼───────────────────────────────────┼──────────────────┘
                   │                                   │
         ┌─────────┴─────────────────┬─────────────────┴─────────┐
         ▼                           ▼                           ▼
┌─────────────────────┐   ┌───────────────────────┐   ┌───────────────────┐
│  Road Sidewalk Mesh │   │  Instanced Scenery    │   │ Roadside Clutter  │
│  • Metro: ~4.4m     │   │  • Metro (>=0.52):    │   │ • Suppress weeds/ │
│    grand boulevard  │   │    Haussmann/comm +   │   │   rocks/roadside  │
│  • Town (<0.52):    │   │    2 flat-top tower   │   │   trees on paved  │
│    ~2.2m narrow     │   │    archetypes + blvd  │   │   town & city     │
│    curbed sidewalk  │   │    trees + parks      │   │   sidewalks       │
│                     │   │  • Town (<0.52):      │   │ • Preserve mapped │
│                     │   │    Close-set 2-4 fl   │   │   parks & rural   │
│                     │   │    rowhouses (proj.   │   │   foliage         │
│                     │   │    half-depth clear), │   │                   │
│                     │   │    0 towers, park &   │   │                   │
│                     │   │    backyard trees     │   │                   │
└─────────────────────┘   └───────────────────────┘   └───────────────────┘
```

### Data Model & Cache Strategy

- **OSM Building Metadata**: Extend each parsed building record with an explicit-height flag (distinguishing real OSM `render_height`/`height`/`building:levels` values from the synthetic low-rise default) and lower the minimum footprint retention distance from `11.0m` to `8.0m` so authentic close-set European town rowhouses are preserved.
- **Settlement Samplers**: Expose zero-allocation linear samplers for `urbanIntensity`, `metroIntensity`, and `urbanMaxHeightM` (which caps at town scale `~11–14m` whenever `metroIntensity` is low, and ramps to regional tower heights only in metros).
- **Cache Version Bump**: Increment the local OSM scenery cache schema version so previously cached courses (including Oudenaarde) cleanly recompute their settlement tier and explicit height flags on next load.

### Guardrails & Verification Strategy

- **Strict Isolation**: All modifications stay strictly inside the 3D renderer subsystem (`render3d`) and its unit test suite; physics, drafting, AI, physiology, Bluetooth, and 2D rendering remain untouched.
- **Performance & Cleanliness**: 100% `THREE.InstancedMesh` rendering, `fog: true` on all materials, zero per-frame heap allocations, strict multi-leg road clearance on every building, and full GPU resource disposal on teardown.
- **Automated & Visual Verification**:
  - Expand unit tests to assert both **Paris (Major Metropolis)** (dense Haussmann avenues, varied flat-top skyline towers with zero spires, wide sidewalks, boulevard trees) and **Oudenaarde-style Small Town** (dense low-rise OSM footprints, close-set 2–4 story rowhouses within `~11m` center offset, narrower `~2.2m` sidewalks, zero Haussmann blocks, zero skyscrapers, zero narrow-street boulevard trees, preserved park trees).
  - Verify live rendering in headless Chromium across both **Paris** and **Oudenaarde** to confirm skyscraper simplicity, town scale, tight sidewalk framing, and zero console errors.
