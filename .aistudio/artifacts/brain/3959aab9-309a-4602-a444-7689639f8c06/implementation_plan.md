# Expansive 85 km 3D Alpine Horizon & Seamless Multi-Tier Terrain Streaming

This update expands the 3D view distance to an 80–90 km alpine horizon so distant hills and mountain ranges frame the course, while eliminating the muddy low-resolution foreground patches and jagged mesh poke-through seams across terrain tiers.

### User Review & Critical Decisions

> [!IMPORTANT]
> All core visual and architectural choices have been confirmed from your answers:

- **Confirmed Decision 1 (80–90 km Alpine Horizon View Distance)**: Extend the ultra-far mountain horizon ring out to **85 km**, expand the mid-ground terrain corridor to **22 km**, and push the camera frustum (`115 km`), sky dome (`105 km`), and clear/partly-cloudy atmospheric fog (`82–92 km`) back so distant mountain massifs remain visible from all broadcast camera angles.
- **Confirmed Decision 2 (Extended Satellite Terrain Blended into Atmospheric Alpine Peaks)**: Eliminate coarse untextured ultra-far triangles poking through mid-ground hills by strictly clamping the ultra-far mesh below the mid-ground terrain footprint and only ramping in vertical exaggeration outside the mid-ground zone, while replacing abrupt binary landcover color switches with smooth, continuous elevation and slope gradient blending.
- **Confirmed Decision 3 (Wider High-Res Radius, Sharper Midground & Multi-Zoom Tile Cascade)**: Expand the high-resolution foreground streaming radius from 3.5 km to **5.5 km** (with a 96-chunk LRU cache and prioritized near-camera baking), double the mid-ground texture resolution with multi-zoom (`Z=14 → Z=13 → Z=12 → Z=11`) tile fallbacks, and widen the high-res road corridor to **1,250 m** so tier transitions are completely seamless.

---

### 1. Overview & Core Concept

- **What It Does**: Delivers a crisp, continuous 3D landscape stretching from razor-sharp roadside terrain out to 85 km mountain ranges without blurry foreground preview tiles, missing tile patches, or overlapping low-poly triangles cutting through mid-ground slopes.
- **Target Audience / Persona**: Players racing or free-riding in the 3D broadcast view (Chase, First-Person, Side 2.5D, Rear Moto, and Helicopter cameras) across both real-world GPX climbs and procedural biome routes.
- **Key Value**: Restores visual immersion and depth perception by ensuring nearby terrain is always sharp before entering the camera's foreground and that distant hills transition smoothly into alpine peaks.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Immediate High-Res Foreground at Race Start**: When a stage loads, the camera's immediate 1.8 km foreground bakes at full `Z=14` satellite detail first, while surrounding chunks up to 5.5 km stream in larger parallel batches and display a 4× sharper mid-ground preview crop before their high-res bake completes.
  2. **Seamless Mid-Ground to Far-Mountain Nesting**: Riding past valleys and foothills shows continuous satellite-draped hills out to 22 km that hand off smoothly at their outer boundary into atmospheric alpine ridges stretching out to 85 km—with zero jagged orange or dark-green triangles poking through mid-ground slopes.
  3. **Panoramic Broadcast & Helicopter Views**: Switching to Helicopter or Chase camera reveals layered mountain ridges up to 85 km away, softly depth-cued by horizon mist rather than clipping out at 35–40 km.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Crisp retro-modern 3D broadcast cycling simulation (supporting both smooth GameCube and faceted N64 style presets).
  - *Color Palette & Mood*: Natural biome-harmonized satellite albedo (`+18%` saturation lift, `1.14×` mid-tone contrast, `3×3` unsharp filter) in the foreground and mid-ground, transitioning into continuous elevation-blended meadow, forest, slate-rock (`#6b7b90`), and alpine snow (`#edf4fa`) with luminous horizon fog (`#b5def8`–`#e0dcc6`).
  - *Viewport & HUD Layering*: Full-bleed 3D WebGL viewport (`w-full h-full`) with unobstructed horizon sightlines and zero-allocation projected 2D rider badges.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Guaranteed Non-Intersecting Tier Nesting & Corridor Overlap**
  - *Chosen Approach*: Widen the Tier 1 (`20 m` vertex step) corridor half-width from `900 m` to `1,250 m` so it fully overlaps the `-120 m` depressed inner trench of Tier 2 (`1,200 m`), and clamp Tier 3 (`~800 m` vertex step) strictly below Tier 2's depressed surface inside the Tier 2 footprint while ramping in Tier 3's `1.20×` vertical exaggeration only outside Tier 2.
  - *Why*: Previously, Tier 1 ended at `900 m` while Tier 2 remained depressed out to `1,200–2,000 m`, and Tier 3 applied `+20%` vertical exaggeration everywhere with only a flat `-180 m` offset—causing coarse untextured Tier 3 triangles to poke right through textured Tier 2 hills on any slope above `300–900 m`.
  - *Alternatives Considered*: Increasing flat depression to `-500 m` alone was rejected because it creates steep artificial cliffs at the tier border without preventing high-altitude (`>2,500 m`) poke-through.
- **Decision 2: Near-First Camera Streaming & Multi-Zoom Satellite Cascade**
  - *Chosen Approach*: Bake immediate camera-adjacent Tier 1 chunks (`<= 1.8 km`) first, expand the Tier 1 high-res streaming radius to `5.5 km` (`96`-chunk LRU), upgrade local Tier 2 mid-ground textures to `1024×1024` (and boundary preview crops from `64×64` to `256×256`), and cascade missing satellite texels through `Z=14 → Z=13 → Z=12 → Z=11 → cached DEM RGB` before smooth biome shading.
  - *Why*: Eliminates the 12× resolution jump right in front of the rider and prevents single-tile network timeouts or cache evictions from leaving flat, muddy single-color rectangles inside a textured hill.
  - *Alternatives Considered*: Blocking race start to pre-bake every tile along a 120 km course was rejected because it would add tens of seconds of upfront loading delay and excessive memory usage.
- **Decision 3: Continuous Multi-Band Elevation & Slope Vertex Blending**
  - *Chosen Approach*: Compute vertex colors on distant terrain using smooth `smoothstep` transitions across elevation bands (valley floor → forest/scrub → alpine rock → snowline) and slope angles (`12°..32°`) rather than hard per-vertex enum cutoffs.
  - *Why*: Prevents coarse 250 m and 800 m triangles from rendering as high-contrast checkerboard patches of dark green and orange-tan.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Multi-Tier Terrain Pipeline Diagram**:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     3D Camera & Atmosphere (115 km Frustum)                  │
│  • Camera Far Clip: 115 km   • Sky Dome Radius: 105 km                       │
│  • Clear / Partly-Cloudy Fog: 6.5–8.5 km Near  ──►  82–92 km Far             │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │
         ┌─────────────────────────────┼─────────────────────────────┐
         ▼                             ▼                             ▼
┌─────────────────────────┐   ┌─────────────────────────┐   ┌─────────────────────────┐
│  Tier 1: Near Corridor  │   │  Tier 2: Mid-Far Vista  │   │ Tier 3: Ultra-Far Peaks │
│  • 480m × 480m chunks   │   │  • 6km × 6km chunks     │   │  • 85km padded horizon  │
│  • 20m vertex spacing   │   │  • 250m vertex spacing  │   │  • ~800m vertex spacing │
│  • ±1,250m corridor     │   │  • 22km spline radius   │   │  • Z=8/Z=9 DEM + synth  │
│  • 6.5km cull radius    │   │  • 58km cull radius     │   │  • Clamped < Tier 2 -180│
│  • 5.5km Z=14 sat stream│   │  • 1024px Z=13/12 sat   │   │  • 1.25x exag outside T2│
│  • 96-slot LRU cache    │   │  • Depressed < 1,200m   │   │  • Smooth alpine blend  │
└────────────┬────────────┘   └────────────┬────────────┘   └─────────────────────────┘
             │                             │
             └──────────────┬──────────────┘
                            ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│           Multi-Zoom Satellite Tile Pool & Stylized Texture Baker            │
│  • Priority 1: Immediate Tier 1 around camera (<= 1.8 km, Z=14, 512×512)     │
│  • Priority 2: Local Tier 2 mid-ground (<= 18 km, Z=13/12, 1024×1024)        │
│    └─► Drapes crisp 256×256 UV-cropped previews onto unbaked Tier 1 chunks   │
│  • Priority 3: Extended Tier 1 ring (1.8..5.5 km) & Tier 2 ring (out to 42km)│
│  • Texel Fallback Cascade: Primary Z ──► Fallback Z-1 ──► Z-2 ──► DEM RGB    │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & Cache Versioning**:
  - Increment `DEM_CACHE_SCHEMA_VERSION` to `4` so previously cached 42 km / 900 m-corridor datasets in IndexedDB cleanly invalidate and rebuild with the 85 km ultra-far grid, 24 km far grid pad, and 1,250 m near-corridor width.
  - Increase `SAT_TILE_POOL_MAX_ENTRIES` from `280` to `640` so active `Z=14`, `Z=13`, `Z=12`, and `Z=11` tiles do not thrash out of memory during multi-chunk batch bakes.
- **Interactive Component & State Mapping**:
  - **Camera Movement & Broadcast Mode Cuts**: Moving along the route or cycling camera modes (`[C]` / look-back / Helicopter) updates chunk visibility out to `6.5 km` (Tier 1) and `58 km` (Tier 2), refreshes LRU ticks within `5.5 km` (Tier 1) and `42 km` (Tier 2), and immediately schedules any unbaked foreground chunks in the progressive satellite baker.
  - **Style Preset & Satellite Overlay Toggles**: Toggling N64/GameCube presets or turning the satellite overlay on/off updates all active Tier 1, Tier 2, and Tier 3 materials in place and triggers an immediate frame render when paused.
