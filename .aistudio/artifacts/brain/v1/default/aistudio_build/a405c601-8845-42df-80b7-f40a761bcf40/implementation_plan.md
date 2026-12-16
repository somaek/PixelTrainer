# Silky-Smooth Sub-Pixel Roadside Scroll & Prop Sprite Caching

Eliminates the perceived roadside scroll stuttering during 1x Smart Trainer racing (`2.0x` visual scroll mode) so the road surface, verge horizon rim, roadside props, and fast foreground pass-by glide at full 60+ FPS with zero pixel-snapping judder or main-thread frame spikes.

### User Review & Critical Decisions

> [!IMPORTANT]
> Based on your feedback, we confirmed that the choppiness occurs during **1x race speed when connected to a Smart Trainer** and affects **all roadside and road-speed elements together**, while cyclists and background terrain layers already look smooth.

- **Confirmed Context**: Smart Trainer 1x race speed (`2.0x` visual scenery scroll multiplier), affecting all roadside and road-speed layers simultaneously.
- **Root Cause Identified**: While cyclists (`cyclistRendererV2.ts`), midground hills (`midTerrainRenderer.ts`), buildings (`buildingRenderer.ts`), and crowds (`crowdRenderer.ts`) render from pre-cached DPR-scaled offscreen canvases using continuous floating-point sub-pixel coordinates, the roadside verge, props, road texture, and foreground pass-by in `pixelTerrain.ts` and `pixelRenderer.ts` currently snap `screenX` and pattern offsets via `Math.round(...)` and execute thousands of individual `ctx.fillRect` calls per frame for tree canopies.
- **Recommended Solution**: Switch all road-speed and foreground scroll coordinates to continuous floating-point values and pre-render complex procedural roadside props (trees, bushes, walls, boulders, km posts) into a DPR-scaled offscreen sprite cache.

---

### 1. Overview & Core Concept

- **What It Does**: Synchronizes all road-speed (`1.0x`/`2.0x`) and foreground (`1.28x`) terrain, verge, and prop layers onto continuous sub-pixel floating-point positioning and cached offscreen sprite blitting—matching the exact rendering pipeline that already makes the cyclists, buildings, and backgrounds look silky smooth.
- **Target Audience / Persona**: Cyclists riding on a BLE Smart Trainer at 1x speed who watch the roadside verge, trees, kilometer markers, and tarmac scroll past continuously.
- **Key Value**: Removes the beat-frequency "stair-step" micro-stutter caused by `Math.round()` coordinate quantization at non-integer pixel velocities (~8–12 px/frame in Trainer Mode) and eliminates CPU frame-time spikes when dense procedural trees scroll through the viewport.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Smart Trainer 1x Ride (`2.0x` Visual Scroll)**: As the rider pedals at steady or varying wattage, the road surface, gravel shoulders, contoured verge rim, roadside trees/walls/posts, and foreground grass blades glide smoothly across the screen at full monitor refresh rate without cadence-like 1px hitching.
  2. ** climbs, Descents & Sector Transitions**: Sloped terrain ribbons, cobble/sterrato surface textures, and road transition seams maintain continuous sub-pixel alignment with the road grade and rider wheels.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Preserves the crisp 16-bit painterly pixel-art aesthetic, top-left directional sunlight, and regional biome palettes (`--background`, `--primary`, `--accent` theme tokens and 10 regional scenery presets).
  - *Component Styling & Layout*: Unchanged HUD and viewport composition; all visual improvements happen directly inside the 2D race canvas rendering pipeline (`pixelRenderer.ts` and `pixelTerrain.ts`).
- **Interactive Feedback & Motion**:
  - Continuous sub-pixel translation (`imageSmoothingEnabled = true` with `high` quality when blitting DPR-supersampled prop sprites, and floating-point `DOMMatrix` pattern transforms for terrain tiles) ensures uniform per-frame displacement regardless of exact speed in km/h.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1: Continuous Floating-Point Scroll Coordinates Over Integer `Math.round()` Snapping**
  - *Chosen Approach*: Remove `Math.round()` quantization from `screenX`, `sx`, and `DOMMatrix` pattern translation offsets across `drawContouredVergeHorizonRim`, `drawGravelRoadShoulders`, `drawForegroundParallaxPassby`, `drawRoadSurfaceTexture`, `createScrolledPattern`, `drawTiledParallaxImage`, and all regional `draw*RoadsideProps` functions.
  - *Why*: In Smart Trainer mode (`2.0x` scroll multiplier), a rider traveling at 32–40 km/h moves ~7.1 to 8.9 pixels per frame at 60 FPS. Rounding `screenX` to an integer forces elements to alternate between advancing 7px and 8px (or 8px and 9px) every few frames, which the human eye immediately perceives as a choppy stutter on high-contrast vertical edges like km posts and tree trunks.
  - *Alternatives Considered*: Locking rider speed to integer pixel multiples (rejected because it falsifies physics and gradient response).
- **Decision 2: DPR-Scaled Offscreen Sprite Cache for Procedural Roadside Props**
  - *Chosen Approach*: Pre-render the procedural roadside props (`drawFrenchPlaneTree`, `drawPolishBirchTree`, `drawCarpathianSpruce`, `drawTuscanCypress`, `drawSeasidePalm`, `drawJapaneseMaple`, `drawGoldenGinkgo`, `drawKoreanRedPine`, `drawMediterraneanOliveTree`, `drawBambooCluster`, and recurring walls/boulders/fences) into a lazy module-level offscreen canvas cache at `2x` supersampled resolution, then blit them via a single `ctx.drawImage()` call per visible prop.
  - *Why*: Previously, `drawPixelFoliageCluster` ran nested loops issuing hundreds of `2x2` `ctx.fillRect` calls per tree directly on the main canvas every frame. Pre-caching reduces per-tree draw cost from ~400 canvas calls to 1 `drawImage` call—matching `buildingRenderer.ts` and `crowdRenderer.ts`.
  - *Alternatives Considered*: Reducing tree detail or lowering prop density (rejected to preserve visual richness).

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```
┌────────────────────────────────────────────────────────────────────────────┐
│                        60+ Hz requestAnimationFrame Loop                   │
│             cameraDistance (continuous float) ──► sceneryDistance          │
└─────────────────────────────────────┬──────────────────────────────────────┘
                                      │
        ┌─────────────────────────────┼─────────────────────────────┐
        ▼                             ▼                             ▼
┌───────────────────┐       ┌───────────────────┐       ┌────────────────────┐
│  Terrain Patterns │       │  Verge & Road     │       │  Roadside Props &  │
│  (pixelTerrain)   │       │  Edge Details     │       │  1.28x Foreground  │
├───────────────────┤       ├───────────────────┤       ├────────────────────┤
│ • Float DOMMatrix │       │ • Contoured Rim   │       │ • Offscreen 2x DPR │
│   scroll offsets  │       │ • Gravel Shoulder │       │   Prop Sprite Cache│
│ • Sloped Ribbon   │       │ • Cobble/Sterrato │       │ • Float screenX    │
│   sub-pixel shear │       │   sub-pixel sx    │       │   ctx.drawImage()  │
└───────────────────┘       └───────────────────┘       └────────────────────┘
```

- **Data Model & State**:
  - Module-level `Map<string, CachedRoadsidePropSprite>` in `pixelRenderer.ts` keyed by prop identifier and device pixel ratio, storing the offscreen `HTMLCanvasElement`, logical dimensions, and anchor offsets.
  - Reusable `CanvasPattern` instances cached alongside `CachedTerrainTiles` in `pixelTerrain.ts` so `fillSlopedTerrainRibbon` updates the pattern transform matrix without recreating pattern objects each frame.
- **Interactive Component & State Mapping**:
  - **Sub-Pixel Coordinate Pipeline**: All world-to-screen projections (`cameraX + (d - sceneryDistance) * pixelsPerMeter`) preserve exact floating-point values into `ctx.translate(screenX, anchorY)` and `drawShearedAtSlope`.
  - **Pattern Transform Pipeline**: `createScrolledPattern` and `fillSlopedTerrainRibbon` pass unrounded floating-point `ox` and `SlopeShearTransform` matrix entries to `DOMMatrix`.
  - **Unit Test Verification**: Add automated tests verifying continuous floating-point coordinate progression (zero integer stair-stepping across sub-pixel camera increments) and cached prop rendering parity.
