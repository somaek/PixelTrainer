# Midground Road-Cut Cliff & Drop-Off Parapet Redesign

Replace the flat, striped midground retaining wall with an unmistakable 16-bit natural rocky cliff face capped by overhanging hillside turf and broken by organic grassy gaps, while polishing the paired valley drop-off parapets across all regional biomes.

## User Review & Critical Decisions

> [!IMPORTANT]
> Your Phase 1 preferences are locked into this plan. Review the visual approach below and approve to begin implementation.

- **Road-Cut Visual Style (Confirmed)**: Natural rocky cliff face with jagged faceted strata, crevices, base scree boulders, and overhanging green turf/topsoil rather than a uniform man-made concrete or stone wall.
- **Frequency & Pacing (Confirmed)**: Keep the existing steep-slope trigger (`+18 m` above the road on the closest midground band), but break long stretches into natural outcrop clusters separated by grassy hillside gaps so it never forms an endless artificial barrier.
- **Drop-Off Parapets (Confirmed)**: Also polish the paired roadside barriers shown on steep valley drop-offs (`-12 m` below the road) across stone, timber, and steel regional styles.
- **Vertical Layering (Recommended Default)**: Render road-cut rock faces behind roadside trees and shrubs on the same band while nudging hilltop trees above the turf overhang, so vegetation grows naturally atop the rocky bluff instead of getting clipped behind a wall.

## 1. Overview & Core Concept

- **What It Does**: Elevates the two cross-slope midground drama features on the closest parallax terrain band (`0.15 km`) so steep climbs and balcony descents immediately read as authentic cycling landscapes rather than abstract geometric ribbons.
- **Target Audience**: Riders viewing the 16-bit side-scrolling race world during climbs, gorges, and mountain descents across all biomes (Alpine, Tuscany, Mediterranean, Northern Classics, French Countryside, Nordic, East Asia, Arid, Desert, and City).
- **Key Value**: Eliminates the visual "corrugated wall" artifact while preserving full 60 fps canvas performance, crisp readability behind overhead rider name badges, and geographic accuracy tied to real elevation profiles.

## 2. User Experience & Visual Design

### Key Visual Experience

1. **Approaching a Steep Hillside Cut**: Instead of a sudden flat blue-grey barrier popping up, the hillside base breaks into rugged, angled rocky bluffs with sunlit rock faces, deep shadowed fissures, scattered scree stones at the verge, and thick tufts of biome-matched grass draping over exposed dark earth along the rim.
2. **Riding Past Long Mountain Cuts**: Long climbs alternate naturally between exposed rock outcrop clusters and narrow grassy bank breaks, preventing visual monotony and keeping rider nameplates legible.
3. **Riding Along Valley Drop-Offs**: Where the hillside falls away sharply below the road edge, riders pass a crisp, immediately recognizable regional safety barrier—stacked stone masonry piers, open dual-rail timber fencing, or galvanized W-beam highway guardrail with delineator reflectors.

### Visual Identity & Theme

- **Aesthetic Direction**: Painterly 16-bit side-scroller pixel/vector craft matching the existing faceted hillside boulders and trees—crisp angled polygons, soft charcoal-navy outlines, and consistent upper-left warm sunlight with cool shadow shifts.
- **Color Palette & Biome Harmony**:
  - *Rock Strata*: Anchored to each biome's curated rock tone blended with warm earthy undertones (pale limestone in Tuscany/Mediterranean/France, cool granite in Alpine/Nordic, warm sandstone in Arid/Desert) rather than uniform cold blue-slate.
  - *Overhanging Turf & Subsoil*: Derived directly from the active biome's meadow/grass and earth tones (rich green turf in European/Alpine/Asian biomes, dry golden-olive scrub grass in Arid/Desert) over a thin dark-loam root undercut.
  - *Drop-Off Parapets*:
    - **Stone Parapet**: Weathered alternating masonry stone blocks, sunlit capstones with mortar joints, stout bollards, and subtle moss accents.
    - **Timber Rail**: Warm weathered cedar/pine posts with dual horizontal rails and open daylight gaps showing the valley drop below.
    - **Steel Guardrail**: Galvanized metallic W-beam profile (bright top flange, shaded center channel, lower glint) on open I-beam posts with small amber/white safety reflectors.
- **Label Band Restraint**: Keep saturation gently muted (~15% softer than cyclist jerseys) and outcrop heights balanced (~16–38 px) so overhead rider nameplates remain effortless to read against the rock face.

## 3. Key Product Decisions & Trade-Offs

- **Organic Outcrop Splitting Over Continuous Walls**
  - *Chosen Approach*: Subdivide contiguous steep road-cut stretches deterministically into varied 90–240 px outcrop bluffs separated by 35–85 px grassy hillside breaks with stepped crag tapers at each end.
  - *Why*: Eliminates the repetitive "ribbon/dam" silhouette while preserving the exact same geographic presence on steep climbs.
  - *Alternatives Considered*: Raising the elevation trigger threshold (would make cuts rarer rather than fixing their silhouette) or keeping one continuous jagged polygon (still reads as a giant uninterrupted fence on long climbs).
- **Faceted Geological Polygons Over Procedural Noise Textures**
  - *Chosen Approach*: Precompute layered angled polygons (silhouette outline, base rock body, sunlit upper-left diagonal facets, irregular crevice shadows, ledge rim highlights, dark topsoil undercut, scalloped overhanging turf cap, and base scree stones) once per course/biome.
  - *Why*: Perfectly matches the existing 16-bit faceted rock outcrops already painted on the hills, scales cleanly at native DPR without blur, and costs virtually zero CPU per frame.
  - *Alternatives Considered*: Tiled bitmap cliff textures (tends to visibly repeat on long climbs and clashes with the crisp polygonal hill facets).
- **Open-Gap Timber & Steel Parapets Over Solid Beams**
  - *Chosen Approach*: Render timber and steel drop-off barriers with genuine open air between rails and posts, plus tapered end terminals on every span.
  - *Why*: Letting the valley/sky peek through between posts makes the height and exposure of a balcony descent immediately readable.
  - *Alternatives Considered*: Simple colored horizontal strips (too easily confused with a curb or retaining wall).

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Rendering Pipeline

```
┌──────────────────────────────────────────────────────────────────────┐
│                   Precomputed Midground Scene Cache                  │
│             (Built once per FarTerrainProfile + Biome)               │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │
            ┌──────────────────────┴──────────────────────┐
            ▼                                             ▼
┌───────────────────────────────┐        ┌──────────────────────────────┐
│  Organic Road-Cut Generator   │        │   Drop-Off Parapet Builder   │
│  (relElev > +18 m on 0.15 km) │        │ (relElev < -12 m on 0.15 km) │
├───────────────────────────────┤        ├──────────────────────────────┤
│ • Split long cuts into bluffs │        │ • Tapered end terminals      │
│   with natural grassy gaps    │        │ • Stone: staggered courses,  │
│ • Jagged crag crest profile   │        │   segmented coping, piers    │
│ • Sunlit facets & crevices    │        │ • Timber: dual open rails,   │
│ • Topsoil undercut + turf lip │        │   beveled posts & shadows    │
│ • Base scree & talus stones   │        │ • Steel: W-beam channel,     │
└──────────────┬────────────────┘        │   I-posts & reflector studs  │
               │                         └──────────────┬───────────────┘
               │                                        │
               ▼                                        ▼
┌──────────────────────────────────────────────────────────────────────┐
│              Per-Frame 0.15 km Band Render Pass (O(log N))           │
│                                                                      │
│  1. Hill Base & Slope Facets ──► 2. Road-Cut Cliff Bluffs            │
│                                           │                          │
│  4. Drop-Off Parapets (Front) ◄── 3. Trees & Props (Above Turf Lip)  │
└──────────────────────────────────────────────────────────────────────┘
```

### Data Model & Caching Strategy

- **Precomputed Road-Cut Span**: Extended in place to hold pre-baked world-space polygon sets for the dark silhouette outline, main cliff mass, sunlit diagonal rock facets, irregular crevice shadows, ledge highlights, dark topsoil undercut, scalloped overhanging turf cap (plus sunlit grass rim), and grounded scree boulders—all sorted by horizontal world bounds for binary-search viewport culling.
- **Precomputed Drop-Off Span**: Extended in place to hold style-specific layered polygons (outline/shadow base, masonry block courses or secondary lower rails, segmented coping/W-beam highlight channel, posts/piers with caps, and optional reflector studs or moss accents) while keeping existing span properties intact for test compatibility.
- **Cross-Slope Palette**: Expanded per biome to compute harmonized rock, warm earth, overhanging turf (base + sunlit rim + underside shadow), crevice shadow, mortar/masonry variation, timber highlight/shadow, and steel W-beam highlight/channel/reflector tones.
- **Prop Clearance Integration**: When placing props on the `0.15 km` band, check whether a candidate tree or structure sits inside a road-cut bluff span and elevate its anchor cleanly onto the bluff crest above the turf overhang so foliage crowns the cliff naturally instead of intersecting the rock face.

### Verification Plan

- Extend automated unit tests to verify organic gap splitting on long road-cut stretches, multi-layered cliff polygon generation (facets, crevices, topsoil, overhanging turf, scree), biome palette contrast, and style-specific geometry for stone, timber, and steel drop-off parapets.
- Run TypeScript compilation, linter, and unit tests, then visually inspect the live canvas to verify the rocky cliff face and drop-off parapets read clearly at race speed.
