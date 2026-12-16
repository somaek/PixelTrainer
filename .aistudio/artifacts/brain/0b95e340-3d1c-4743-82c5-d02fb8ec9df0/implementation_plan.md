# Mid-to-Far Seam Blending, Biome Palette Harmony & `B` / `Shift+B` Debug Workflow

## Overview
We will refine the visual integration between the 16-bit procedural satellite far-terrain ridges (`farTerrainRenderer.ts`) and the curated `mid-*.png` midground layer (`pixelRenderer.ts`), harmonizing biome lighting temperatures and adding live status feedback and cache re-sampling on `B` / `Shift+B`.

## Confirmed Design Decisions
- **Climb Reveal via Horizon Parallax Shift**: Distant satellite ridges anchor to the course's baseline elevation and follow the far-layer vertical elevation parallax shift (`horizon.farTopY` / `horizon.farBottomY`, shifting gently by ~40–60px from valley to summit while `mid-*.png` drops ~180–220px), so climbing naturally reveals the towering far ridges above the descending midground trees and hills.
- **Keyboard-Only `B` & `Shift+B` Debug Controls**: Keep the HUD clean without extra on-screen buttons; `B` toggles live with a detailed status toast (`"Far: Satellite Ridges (4 bands)"`, `"Far: Satellite Ridges (fallback -> Static PNG)"`, or `"Far: Static PNG"`), and `Shift+B` invalidates the active course's cached `farTerrain` profile and re-samples it fresh in the background.

## Visual Integration & Blending Architecture

```
+-------------------------------------------------------------------------+
| 1. Sky & Clouds Pass (drawPixelSky)                                     |
|    - Active biome sky horizon color & lighting temperature tint         |
+-------------------------------------------------------------------------+
                                    |
                                    v
+-------------------------------------------------------------------------+
| 2. Procedural 16-Bit Satellite Ridges (drawFarTerrainRidges)            |
|    - Vertical anchor tracks horizon.farBottomY & midSkylineY            |
|      so climbing (elevRatio 0 -> 1) reveals peaks above mid-*.png       |
|    - Auto-contrast & ~12% biome lighting temperature tint:              |
|      * Warm golden haze: arid, tuscany, desert                          |
|      * Crisp cool blue haze: alpine, nordic                             |
|      * Humid pale mist: east-asia                                       |
|      * Balanced daylight/overcast haze: french-countryside, classics    |
|    - Softly dithered 4x4 Bayer atmospheric horizon mist band right      |
|      behind the upper silhouette edge of mid-*.png (midSkylineY)        |
+-------------------------------------------------------------------------+
                                    |
                                    v
+-------------------------------------------------------------------------+
| 3. Atmospheric Horizon Mist & Midground Pass                            |
|    - drawAtmosphericHorizonMist(...)                                    |
|    - drawParallaxFoothills(...) (mid-*.png melts over the dithered mist)|
+-------------------------------------------------------------------------+
```

## Core Implementation Details

### 1. Seamless Mid-to-Far Seam Blending & Climb Parallax Reveal
- **Climb-Synchronized Vertical Anchoring**:
  - Anchor the 4 satellite bands to the far horizon baseline that shifts with `horizon.farShiftY` (~40–60px from valley to summit) while computing peak heights relative to a stable course valley/baseline elevation (with only a subtle 15% rider-altitude perspective term). As you climb and `mid-*.png` drops by ~180–220px, the 2.5 km–28 km satellite ridges progressively emerge above the midground silhouette just like the static `far-*.png` mountains.
- **Dithered Mid-Skyline Atmospheric Mist Band**:
  - Pass `midTopY`, `midBottomY`, and `midRenderHeight` into `drawFarTerrainRidges`.
  - Right behind the upper silhouette edge of `mid-*.png` (`midSkylineY = midTopY + midRenderHeight * 0.28`), render a softly dithered 4×4 Bayer atmospheric horizon mist gradient tinted with the active biome's sky horizon color. This feathers the lower slopes of the 2.5 km and 6 km ridges into the horizon sky tint before `mid-*.png` composites over them, eliminating any hard horizontal cutout line.

### 2. Auto-Contrast Against Sky & ~12% Biome Palette Harmony
- **Biome Lighting Temperature Grading**:
  - Resolve a biome-specific lighting temperature tint from the active `RouteTheme` / `SceneryPresetId` (`scenerySelector.ts` sky horizon color + biome mood):
    - `arid`, `tuscany` (`strade`), `desert` (`middleeast`), `front-range`: Warm golden-amber haze (`#f5dec0`) blended at ~12% into ridge highlights and shadows.
    - `alpine`, `nordic` (`poland`), `alpine-foothills`: Crisp cool alpine-blue haze (`#cbe7fc`) blended at ~12%.
    - `east-asia` (`kyushu`, `gyeongnam`, `poyang`): Humid pale celadon/pearl mist (`#e6f4ee`) blended at ~12%.
    - `northern-classics` (`roubaix`, `ardennes`), `city`: Cool overcast slate mist (`#d2dce8`) blended at ~12%.
    - `mediterranean` (`coastal`, `croatia`), `french-countryside` (`france`): Sunlit azure-cream daylight tint (`#e4f3fa`) blended at ~12%.
- **Sky Auto-Contrast Guard**:
  - Ensure ridge crests maintain clear silhouette separation against the lower sky horizon color by enforcing a minimum luminance contrast delta between the upper ridge face/crest and `skyHorizonColorHex`, preventing washed-out or cloudy satellite tiles from disappearing into bright horizon skies.

### 3. `B` Mode Status Toast & `Shift+B` Fresh Re-Sample
- **`B` Toggle Status Toast**:
  - When pressing `B`, inspect whether the active course currently has ready `farTerrain` bands and display:
    - `"Far: Satellite Ridges (4 bands)"` when `farTerrain` is loaded and active.
    - `"Far: Satellite Ridges (fallback -> Static PNG)"` when satellite mode is enabled on a course without `farTerrain` data.
    - `"Far: Static PNG"` when toggled to static background mode.
- **`Shift+B` Cache Clear & Live Re-Sample**:
  - When pressing `Shift+B`, clear the in-memory and IndexedDB cached `farTerrain` for the active course, display `"Far: Re-sampling satellite ridges…"`, and invoke `ensureFarTerrainForCourse(activeRoute, { forceRefresh: true })`. When sampling finishes, swap in the freshly sampled profile and show `"Far: Satellite Ridges (re-sampled 4 bands)"`.
