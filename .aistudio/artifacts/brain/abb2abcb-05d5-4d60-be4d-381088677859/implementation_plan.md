# Midground Hillside Prop Scatter, Homestead Vignettes & Painter's-Order Layering

Breaks up the uniform ridge-crest line of trees and buildings in `src/game/midTerrainRenderer.ts` by scattering props across the full hillside depth between each band's DEM ridge crest and a fixed per-band floor baseline, grouping cottages and barns into multi-prop homestead vignettes, adding per-prop scale and canopy tint variation, clumping trees into natural irregular copses with open grassy breathing room, and sorting visible props back-to-front by vertical base anchor (`anchorY` ascending).

## User Review & Critical Decisions

> [!IMPORTANT]
> This plan strictly modifies **only** `src/game/midTerrainRenderer.ts` (leaving `farTerrainRenderer.ts`, physics, AI, and roadside buildings/crowds untouched) and incorporates all user specifications from Phase 1:

- **Fixed World-Space Per-Band Floor Baseline (`bandFloorY`)**:
  - Each band defines its visible slope span strictly in its own fixed world coordinate space (`topY = ridgeY(distM) + CREST_INSET_PX` down to a static per-band `bandFloorY`), never dynamically against the next closer band's scrolling ridge so props never bob vertically under parallax.
  - Staggered `bandFloorY` values relative to `vergeAnchorY = 0` (`MID_HORIZON_OFFSET = [-92, -48, -12]`):
    * **Back mid band (`1.1 km`, `bIdx = 0`)**: `bandFloorY = -44` (~55–60% down from the 1.1 km horizon toward the road verge, sitting right behind the 0.45 km band's average crest).
    * **Middle mid band (`0.45 km`, `bIdx = 1`)**: `bandFloorY = -14` (~80–85% down toward the road verge, sitting behind the 0.15 km band's average crest).
    * **Front mid band (`0.15 km`, `bIdx = 2`)**: `bandFloorY = +12` (slightly below the road center verge so hills never gap on climbs, with `usableSpanRatio = 0.74` capping cottages and trees safely above the curb and rider name badges).
  - **Shallow-Hill & Flat-Valley Safeguard**: When `rawSpan = bandFloorY - topY < MIN_SLOPE_SPAN_PX` (`16px`), mid-slope props (`slopeDepth > 0.15`) are culled, and on moderate hills `maxAllowedSlopeDepth = Math.min(1, rawSpan / 58)` prevents rows of trees from squishing onto a single horizontal line.
- **Perspective Scaling Driven by Vertical Pixels Dropped + Canopy Tint Variants**:
  - Perspective depth scale is computed from actual vertical pixels dropped below the ridge crest (`depthFactor = Math.min(1, (anchorY - topY) / 70)`, `perspectiveScale = 0.78 + depthFactor * 0.34`, ranging `0.78` near the top crest up to `1.12` on the lower slope).
  - Combined with deterministic per-prop variation (`±18–22%` on trees mixing tall mature trees with shorter saplings/shrubs; `0.85–1.10` on rural structures) and 3 pre-rendered canopy tint variants per tree sprite (`-8%` cool deep forest shade, `0%` natural base, `+8%` warm sunlit olive-gold crown).
- **Multi-Prop Homestead Vignettes (`0.30–0.80` Slope Depth) with Front-Door Exclusion Zones**:
  - Every rural structure on the `0.45 km` and `0.15 km` bands spawns as one of 4 deterministic regional vignette archetypes (`Cottage + Windbreak` ~45%, `Farmstead Pair` ~30%, `Field-Edge Barn` ~15%, `Tiny Hamlet` ~10% on wider gentle slopes):
    * Subtle leveled earth/dry-grass yard pad (`buildingY - 1px`), 1–2 back-framing trees (`buildingY - 2` to `-4px`), optional offset outbuilding/barn/shed (`buildingY - 1` to `+3px`, `dx = ±18–28px` scaled), and a low foreground grounding wall/fence/hedge/bale (`buildingY + 2` to `+4px`).
  - Registers a front-door exclusion zone (`±(buildingWidth * 0.75)` horizontally and `-2px` to `+12px` vertically around `buildingY`) so random hillside trees never block building facades.

---

## 1. Overview & Core Concept

- **What It Does**: Transforms midground hill props from a single-file line along the top silhouette into a deep, three-dimensional hillside tapestry of irregular tree copses, open rolling pastures, and nestled rural homesteads.
- **Target Audience / Persona**: Players riding scenic routes who expect organic, hand-crafted 16-bit landscape depth where groves climb up and down hillside flanks and farmhouses sit naturally tucked into the mid-slope with framing trees and stone walls.
- **Key Value**: Eliminates artificial "cardboard cutout" ridge lines while keeping 100% deterministic world-space caching and zero-allocation 60fps Canvas 2D rendering.

---

## 2. User Experience & Visual Design

- **Key Visual Flows**:
  1. **Full-Slope Depth Scatter**: As hills scroll past, trees, boulders, and homesteads populate the entire hillside face from the upper ridge down to the lower valley floor, naturally occluded by closer hill bands in front.
  2. **Clustered Copses & Open Rolling Ridges**: Low-frequency multi-octave world-space density waves create dense 3–7 tree woodland copses alternating with wide, open grassy ridge stretches where the sculpted hillside curves and curved agricultural field patches breathe cleanly.
  3. **Grounded 0° Vertical Props**: Every tree, boulder, and cottage stands strictly `0°` vertical with a soft dark oval ground contact shadow (and leveled terrace plinth beneath cottages/barns) so mid-slope props sit embedded in the grass rather than floating or tilting.
- **Visual Identity & Theme**:
  - *Canopy Tint Diversity*: Each tree and shrub sprite is pre-rendered in 3 subtle 16-bit canopy shifts (`cool-shade`, `base`, `warm-sun`) so overlapping trees within a 3–7 tree copse separate cleanly in hue and brightness.
  - *Back-to-Front Painter's Order*: Sorting visible props within each band by `relY` (`anchorY` ascending) ensures lower-slope trees cleanly overlap the trunks of upper-slope trees and foreground stone walls overlap cottage foundations.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Fixed Per-Band `bandFloorY` vs. Dynamic Next-Band Occlusion**
  - *Chosen Approach*: Anchor `bandFloorY` to a constant world-space baseline per band (`[-44, -14, +12]` relative to `vergeAnchorY = 0`) and let closer bands naturally draw over lower-slope props on distant bands.
  - *Why*: Computing a back band's slope span from the closer band's instantaneous ridge elevation causes back-band trees to bob up and down as the closer band scrolls at a faster parallax rate.
- **Decision 2: Spatial Culling by `worldX` + Per-Frame Visible Painter's Sort by `relY`**
  - *Chosen Approach*: Keep `band.propSlots` indexed by `minWorldX` for `O(log N)` binary-search viewport culling, collect the ~15–45 visible props in the current viewport into a reusable module-level scratch buffer, and sort that small visible slice by `relY` ascending (`a.relY - b.relY || a.worldX - b.worldX`) before calling `ctx.drawImage()`.
  - *Why*: Preserves `O(log N)` culling across 60 km courses while guaranteeing strict back-to-front painter's order (`anchorY` ascending) for all overlapping trees and homestead vignettes at negligible CPU cost.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                 One-Time WeakMap Precomputation Per Mid Band                 │
│                                                                              │
│  1. Fixed Per-Band Slope Span at distM:                                      │
│     • topY = ridgeY(distM) + CREST_INSET_PX (3px)                            │
│     • bottomY = BAND_FLOOR_REL_Y[bandIndex] ([-44, -14, +12])                │
│     • rawSpan = bottomY - topY (cull deep props if rawSpan < 16px)           │
│     • usableSpan = rawSpan * USABLE_SPAN_RATIO[bandIndex] (0.82, 0.82, 0.74) │
│                                                                              │
│  2. Pass A — Rural Homestead Vignettes (slopeDepth 0.30..0.80):              │
│     • Archetypes: Cottage+Windbreak (45%), Farmstead Pair (30%),             │
│       Field-Edge Barn (15%), Tiny Hamlet (10%)                               │
│     • Emits: Yard Pad (Y-1) + Back Trees (Y-3) + Main Cottage (Y)            │
│       + Offset Barn/Shed (Y±2) + Foreground Wall/Hedge/Fence (Y+2.5)         │
│     • Records Front-Door Exclusion Box [worldX ± 0.75*W, Y - 2 .. Y + 12]    │
│                                                                              │
│  3. Pass B — Low-Frequency Clustered Tree Copses & Outcrops:                 │
│     • Seeded copse density wave -> 3–7 overlapping mixed-height trees        │
│       across slopeDepth [0.0 .. maxAllowedDepth] + open grassy clearings     │
│     • Vertical-drop perspectiveScale (0.78..1.12) * tree variation (±20%)    │
│       + tintVariant (-1 = -8% cool, 0 = base, +1 = +8% warm canopy)          │
└───────────────────────────────────────┬──────────────────────────────────────┘
                                        │
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                  Per-Frame Render (drawMidTerrain Stage 4)                   │
│                                                                              │
│  • Binary-search visible prop slice by [minVisibleWorldX, maxVisibleWorldX]  │
│  • Sort visible slice in reusable buffer by anchorY ascending (a.relY - b.relY)│
│  • Draw optional homestead yard pad ellipse & blit tinted 0° vertical sprite │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Key Data Structures & Rendering Updates
- **3 Canopy Tint Variants in `PreRenderedMidPropSprite`**:
  - Extend `PreRenderedMidPropSprite` with `tintedCanvasesByBand` and `flippedTintedCanvasesByBand` for the 3 tint variants (`0`: cool `-8%`, `1`: base `0%`, `2`: warm `+8%`), and add `tintVariant?: 0 | 1 | 2` and `yardPadRx?: number` to `PrecomputedMidPropSlot`.
- **Mid-Slope Ground Embedding**:
  - Tree, conifer, scrub, and rock templates use soft oval ground contact shadows (`drawTreeGroundShadow`) without protruding subterranean trunks, while rural structure and wall templates use a compact grounded stone/earth plinth (`4px`) + soft contact shadow so buildings sit cleanly on mid-slope grass at any `slopeDepth`.
