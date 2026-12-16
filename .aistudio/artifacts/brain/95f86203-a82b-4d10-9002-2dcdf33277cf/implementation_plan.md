# Three-Mode 3D Terrain Coloring (500m–1000m Corridor Blend Default)

Introduce a three-mode 3D terrain coloring system where the default **Blended** mode renders crisp biome vertex colors (with close-up procedural micro-detail) within **500m** of the road centerline, smoothly blends into stylized Esri satellite imagery between **500m and 1,000m**, and renders 100% satellite imagery beyond **1,000m**, while pressing **`T`** cycles through **Blended $\rightarrow$ Satellite $\rightarrow$ Vertex Colors**.

## User Review & Critical Decisions

> [!IMPORTANT]
> Both interactive clarifications have been confirmed and incorporated into this plan:

- **Confirmed Decision 1 — Corridor Distance Measurement**: The 500m–1000m blend zone is measured by perpendicular distance from the road centerline (`0m–500m` = 100% vertex colors, `500m–1000m` = smooth Hermite transition, `>= 1000m` = 100% satellite imagery).
- **Confirmed Decision 2 — `T` Key Cycle Order & Default**: The default terrain mode is **Blended**, and pressing **`T`** cycles in the order **`Blended` $\rightarrow$ `Satellite` $\rightarrow$ `Vertex Colors` $\rightarrow$ `Blended`** with a corner HUD toast notification on each press.

---

## 1. Overview & Core Concept

- **What It Does**: Combines the clean, stylized clarity of biome/elevation/slope vertex coloring along the immediate race corridor (`0m–500m` from the road) with the photographic realism of satellite mountain vistas in the far distance (`> 1,000m`), joined by a seamless `500m`-wide transition band (`500m–1,000m`).
- **Target Audience / Persona**: Riders and spectators using the 3D view who want crisp, artifact-free roadside terrain up close while keeping real-world satellite peaks and valleys on the horizon.
- **Key Value**: Eliminates blurry low-zoom satellite pixelation near the road by default while preserving full player choice via the 3-way `T` toggle.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Default Launch (`Blended` Mode)**: When a 3D race or stage loads, terrain within `500m` of the road uses rich biome vertex coloring (accented by close-up procedural grass/duff and cut-bank rock micro-detail within `230m` of the camera). Across `500m–1,000m` from the road, vertex colors cross-fade smoothly (`smoothstep(500.0, 1000.0, roadDistM)`) into streamed Esri satellite imagery, reaching 100% satellite beyond `1,000m`.
  2. **Cycling Terrain Modes (`T` Key)**:
     - Press **`T`** once: switches to **`Satellite`** (100% satellite imagery everywhere from the road verge out to the horizon, with close-up micro-detail). Shows toast: **`Terrain: Satellite`**.
     - Press **`T`** again: switches to **`Vertex Colors`** (100% biome vertex coloring everywhere). Shows toast: **`Terrain: Vertex Colors`**.
     - Press **`T`** a third time: returns to **`Blended`** (`0–500m` vertex colors, `500–1000m` blend, `> 1000m` satellite). Shows toast: **`Terrain: Blended (500m–1km)`**.
- **Visual Identity & Harmony**:
  - Because vertex colors are already satellite-harmonized during chunk construction, the `500m–1,000m` transition band blends naturally without harsh hue or luminance seams.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Per-Vertex Corridor Distance Attribute (`aRoadDist`) + Shader Mix**:
  - *Chosen Approach*: Store the precomputed road-corridor distance (`roadDists[idx]`, extended via O(1) `spline.queryCorridorDistance` when outside the 64m fine road hash) in a 1-float vertex attribute `aRoadDist` on Tier 1 (`480m` chunks covering `0–1,250m`) and Tier 2 (`6km` chunks) geometries. In the `MeshLambertMaterial.onBeforeCompile` shader, replace standard `vColor * map` multiplication with an explicit `mix(vColor.rgb, satTex.rgb, satWeight)` driven by `vRoadDist` and a shared `uTerrainColorMode` uniform.
  - *Why*: Avoids double-darkening (`vColor * map`) while allowing all three modes to share the same compiled shader program—toggling `T` updates a single uniform in O(1) without recompiling shaders or rebuilding chunk meshes.
- **Decision 2 — Smart Satellite Streaming in Blended & Satellite Modes**:
  - *Chosen Approach*: Keep background Esri tile streaming active whenever mode is `'blended'` or `'satellite'`, and pause background fetches when mode is `'vertex'`. Additionally, in `'blended'` mode, Tier 1 chunks whose entire footprint lies inside `< 480m` of the road never need high-zoom `Z=14` satellite bakes until the user switches to full `'satellite'` mode, saving bandwidth and frame budget.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     Keyboard Shortcut Handler ('KeyT')                       │
│     Cycles TerrainColorMode3D: 'blended' (default) -> 'satellite' -> 'vertex'│
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                        ThreeSceneRenderer (SceneManager)                     │
│  • terrainColorMode: TerrainColorMode3D = 'blended'                          │
│  • setTerrainColorMode(mode) / cycleTerrainColorMode()                       │
│  • Backwards-compatible setSatelliteOverlayEnabled(bool)                     │
└──────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                           Terrain3D (Mesh & Shader)                          │
│  ┌───────────────────────────────────┐  ┌──────────────────────────────────┐ │
│  │ Tier 1 & Tier 2 BufferGeometries  │  │ MeshLambertMaterial Shader Hook  │ │
│  │ • color (vec3 biome vertex color) │  │ • vRoadDist from aRoadDist       │ │
│  │ • uv (vec2 chunk satellite UV)    │  │ • satWeight = mode == 'blended'  │ │
│  │ • aRoadDist (float distance in m  │  │     ? smoothstep(500, 1000, d)   │ │
│  │   from road centerline via O(1)   │  │     : (mode == 'satellite' ? 1:0)│ │
│  │   fine + 480m corridor hashes)    │  │ • diffuse = mix(vColor, sat, w)  │ │
│  └───────────────────────────────────┘  └──────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State**:
  - `export type TerrainColorMode3D = 'blended' | 'satellite' | 'vertex';`
  - `uTerrainColorMode` shared uniform (`{ value: 0 }` for `'blended'`, `1` for `'satellite'`, `2` for `'vertex'`).
- **Interactive Component & State Mapping**:
  - Pressing `T` invokes `cycleTerrainColorMode()` on `ThreeSceneRenderer` (or updates state ref in `App.tsx` and calls `setTerrainColorMode(next)`), immediately updating `uTerrainColorMode.value`, refreshing chunk material map bindings if switching to/from `'vertex'`, resuming any deferred satellite chunk bakes when entering `'blended'` or `'satellite'`, and displaying the HUD toast.
