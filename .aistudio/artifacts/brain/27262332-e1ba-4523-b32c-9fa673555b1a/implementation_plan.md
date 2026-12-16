# Organic Low-Poly 3D Tree & Forest Upgrade

Upgrade the 3D tree geometry, canopy shading, biome color palettes, and grove placement so roadside and forest trees look rich, natural, and cohesive with the faceted GameCube/N64 aesthetic and satellite-textured hills—while preserving 60fps `InstancedMesh` rendering and zero per-frame memory allocations.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All architectural and visual parameters below follow your specification while strictly preserving existing physics, drafting, AI, trainer integration, and 2D mode.

- **Paired Trunk & Foliage Instanced Layers**: Trunks and foliage canopies are separated into dedicated `InstancedMesh` layers for each tree archetype. This allows per-tree foliage hue and brightness variation via `setColorAt` without tinting tree bark green, and enables GPU wind sway exclusively on foliage crowns while trunks remain rooted.
- **Baked Volumetric Canopy AO + Satellite-Harmonized Palettes**: Rather than flat uniform greens, each tree crown bakes radial + vertical ambient occlusion and per-facet micro-variation into vertex colors (`~0.52–0.65` cool inner/lower shadow up to `~1.05–1.12` warm sunlit crown tips) that multiply cleanly against desaturated, biome-curated palettes tuned to Esri World Imagery hills.
- **Root Skirt Grounding & Undergrowth Blending**: Every trunk flares into a `-1.4m` root skirt below local ground level so trees on steep alpine or coastal side-slopes never float, complemented by multi-age sapling companions and low roadside shrubs tucked near trunk bases.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces geometric primitive trees ("lollipop" spheres and smooth cones) with four sculpted, multi-lobe faceted tree archetypes (`broadleaf`, `cypress`, `umbrellaPine`, and `conifer`), paired with natural bark shading, volumetric canopy depth, organic multi-age clumping, and a gentle GPU vertex-shader breeze.
- **Target Audience / Persona**: Cyclists and spectators riding or watching 3D courses across Alpine, Tuscan, Mediterranean, Nordic, Northern Classics, East Asian, and Arid biomes.
- **Key Value**: Eliminates harsh "plastic toy" contrast between procedural 3D vegetation and real-world satellite terrain tiles, giving forests and roadside tree lines natural silhouette variety, depth, and life at zero extra CPU frame cost.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Course Load & Biome Selection**: When a 3D race loads, the scenery and roadside clutter systems automatically select the biome's primary and secondary tree archetypes and satellite-matched foliage palette.
  2. **Riding Through Near-Road & Midground Forests**: As the peloton moves along the route, riders pass organically grouped tree groves (a mature primary tree flanked by shorter saplings and base undergrowth shrubs) whose upper crowns sway gently in a continuous rolling breeze.
  3. **Seamless Near-to-Far Visual Continuity**: Roadside accent trees within the streaming near-road window share the exact same geometry archetypes, baked AO, and color palettes as midground OpenFreeMap forest polygons and distant hillside groves.

- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Crisp faceted low-poly (GameCube / N64 style) using perturbed icosahedral lobes and star-modulated bough whorls with flat-shaded normals (`flatShading: true`, `vertexColors: true`).
  - *Color Palette & Mood*: Desaturated, earthy greens and olive tones calibrated to blend naturally with satellite imagery:
    - **Tuscany / Mediterranean**: Sun-baked olive, cypress sage, and warm umbrella-pine greens (`#6f7b4c`, `#4c623d`, `#364933`, `#7e8759`, `#8c874c`).
    - **Alpine / Nordic**: Deep spruce, slate pine, and cool sub-alpine needle tones (`#344c41`, `#3e5842`, `#4c6343`, `#5e7163`).
    - **French Countryside / Northern Classics / City**: Rich oak, beech, and hedgerow greens (`#4d683b`, `#667d44`, `#3a5235`, `#7a8245`).
    - **East Asia**: Lush cedar and mountain broadleaf greens (`#3a5640`, `#4b6446`, `#6d804c`).
    - **Arid / Desert**: Dry scrub olive, dusty sage, and sun-bleached chaparral tones (`#6e7754`, `#7c7c52`, `#888c6b`).
  - *Bark & Trunk Shading*: Tapered 6-sided trunks with natural bend, upper fork limbs, and baked vertex-color gradient transitioning from dark earthy soil AO at the flared root base to weathered warm bark higher up.
  - *Interactive Motion*: A lightweight `onBeforeCompile` vertex shader on the shared foliage material applies a slow, phase-shifted sinusoidal horizontal sway to upper crown vertices (`y > 2.0m`) driven by a single shared time uniform.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Separate Trunk and Foliage `InstancedMesh` Layers per Archetype**
  - *Chosen Approach*: Each tree archetype outputs `{ trunkGeo, foliageGeo }` and renders via paired trunk and foliage instanced meshes sharing identical instance transform matrices.
  - *Why*: Allows rich per-instance foliage color jitter (`±8%` luminance + warm/cool shift via `setColorAt`) and foliage-only wind displacement without tinting tree trunks green or bending rooted trunks off their hillside anchors.
  - *Alternatives Considered*: Single merged mesh with vertex colors only (rejected because `setColorAt` multiplies the entire instance uniformly, which turns brown bark green when tinting foliage).

- **Decision 2: Baked Volumetric Vertex AO + Per-Face Micro-Variation**
  - *Chosen Approach*: Precompute per-vertex luminance and warmth across the merged canopy bounding volume at geometry creation time (`~0.52–0.65` at the inner/bottom core, `~0.85–0.92` mid-crown, `~1.05–1.12` warm sunlit top tips, plus `±4%` deterministic per-triangle jitter).
  - *Why*: Gives multi-lobe low-poly crowns immediate 3D depth and leaf-cluster definition even inside shadows or under flat ambient light, with zero runtime shader overhead.
  - *Alternatives Considered*: Screen-space ambient occlusion (SSAO) post-processing (rejected to preserve 60fps performance and crisp low-poly edges).

- **Decision 3: Multi-Age Companion Clumping & Undergrowth Skirts**
  - *Chosen Approach*: Spawn primary trees alongside 1–2 shorter companion saplings (`0.55–0.80x` height, offset `2.5–6.5m` away with full road/water/building clearance checks) and bias low roadside bushes toward tree bases.
  - *Why*: Real trees rarely stand at uniform spacing and identical heights; clustered multi-age silhouettes and base shrubs naturally anchor trees into the terrain.

---

## 4. Technical Architecture & Data Strategy

### Architecture & Component Diagram

```
┌──────────────────────────────────────────────────────────────────────────┐
│                     3D Tree Geometry & Palette Engine                    │
│                                                                          │
│  ┌─────────────────────────┐          ┌───────────────────────────────┐  │
│  │   Organic Trunk Builder │          │  Perturbed Canopy Lobe Engine │  │
│  │  • -1.4m Flared Skirt   │          │  • Icosahedron(1,1) Normal    │  │
│  │  • Natural Curve & Fork │          │    Jitter & Silhouette Scale  │  │
│  │  • Baked Soil-to-Bark   │          │  • Volumetric Canopy AO +     │  │
│  │    Vertex Color Gradient│          │    ±4% Per-Face Micro-Tint    │  │
│  └────────────┬────────────┘          └───────────────┬───────────────┘  │
│               └───────────────────┬───────────────────┘                  │
│                                   ▼                                      │
│        ┌─────────────────────────────────────────────────────────┐       │
│        │       4 Paired Archetypes: { trunkGeo, foliageGeo }     │       │
│        │   1. Broadleaf   2. Cypress   3. UmbrellaPine  4. Conifer│      │
│        └──────────────────────────┬──────────────────────────────┘       │
└───────────────────────────────────┼──────────────────────────────────────┘
                                    │
                  ┌─────────────────┴─────────────────┐
                  ▼                                   ▼
┌───────────────────────────────────┐ ┌────────────────────────────────────┐
│     Midground & Forest Scenery    │ │   Streaming Roadside Clutter Ring  │
│  • OpenFreeMap Forest Polygons &  │ │  • 20m Slice Ring Buffer           │
│    Procedural Groves              │ │  • Paired Primary/Secondary Trunk  │
│  • Multi-Age Sapling Companions   │ │    & Foliage Instanced Layers      │
│    (0.55–0.80x scale, 2.5–6.5m)   │ │  • Companion Saplings + Base Bush  │
│  • Non-Uniform Scale & Trunk Lean │ │    Undergrowth Skirts              │
└─────────────────┬─────────────────┘ └─────────────────┬──────────────────┘
                  └─────────────────┬───────────────────┘
                                    ▼
┌──────────────────────────────────────────────────────────────────────────┐
│                  Shared GPU Foliage Wind Shader (uTime)                  │
│  • MeshLambertMaterial.onBeforeCompile vertex displacement (y > 2.0m)    │
│  • Zero per-frame CPU matrix updates or heap allocations                 │
└──────────────────────────────────────────────────────────────────────────┘
```

### Data Model & Archetype Specifications

1. **Four Natural Tree Archetypes**:
   - **Broadleaf (Oak / Beech / Countryside Deciduous)**: Crooked forked trunk with 2–3 angled upper limbs supporting 5–6 overlapping, asymmetrically arranged faceted canopy lobes of varied radii and heights.
   - **Cypress (Mediterranean / Tuscan Cypress)**: Sturdy short lower trunk supporting 5–6 stacked, overlapping perturbed teardrop puffs that swell in the lower-middle third and taper to an organic, slightly asymmetrical tip.
   - **Umbrella Pine (Mediterranean / Coastal Stone Pine)**: Gently leaning tall bare trunk splitting into 3 spreading upper limbs supporting a multi-tiered flat-topped crown built from 6–7 wide overlapping foliage pads.
   - **Conifer (Alpine / Nordic Spruce & Pine)**: Tapered trunk supporting 5–6 drooping bough whorls crafted with star-modulated jagged outer rims (6–8 uneven branch tips per tier, rotationally offset between tiers, with a fuller lower skirt and irregular crown tip).

2. **Per-Instance Transform & Color Variation**:
   - **Non-Uniform Scaling & Lean**: Independent horizontal (`0.78–1.35x`) and vertical (`0.72–1.42x`) scale factors, random Y yaw (`0..2π`), and subtle natural trunk tilt (`±2° to ±5.5°` along a seeded horizontal axis) composed into a single pre-allocated `THREE.Matrix4` written to both trunk and foliage instances.
   - **Deterministic Color Jitter**: Selects a base hex from the active biome's satellite-harmonized palette and applies `±8%` luminance variation plus a subtle warm/cool channel shift into a pre-allocated `THREE.Color` passed to `foliageMesh.setColorAt(...)`.

3. **Lifecycle & Resource Management**:
   - All temporary geometries created while assembling trunk branches and canopy lobes are disposed immediately after merging.
   - Paired trunk and foliage `BufferGeometry` and `MeshLambertMaterial` instances are cleanly released via `.dispose()` on scene teardown.
