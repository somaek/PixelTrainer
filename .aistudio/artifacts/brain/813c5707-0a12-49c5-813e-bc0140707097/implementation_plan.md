# Realistic 3D Road Intersections for Shared Routes & Crossings

Transform raw overlapping road splits, merges, and 4-way crossings into engineered European road intersections with seamless flared asphalt aprons, rounded curb fillets, authentic lane markings, and dynamic race-day directional arrows and barriers that automatically guard whichever branch is closed on the current pass.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> All three design choices below were confirmed during clarification and drive the geometry, markings, and race-day props across every shared-road junction.

- **Confirmed Decision 1 — Road Surface & Marking Style**: **European junction with paved apron and markings** — continuous asphalt flare with rounded outer fillets, suppressed cross-cutting stripes, dashed yield/continuity lines, and painted white gore chevrons in Y-split pockets.
- **Confirmed Decision 2 — Race-Day Furniture**: **Race direction arrows and light barriers on the closed leg** — high-visibility European race chevron arrow signs plus lightweight metal barriers blocking the inactive branch, switching automatically between passes so riders never clip through a closed-leg barrier.
- **Confirmed Decision 3 — Covered Junction Types**: **Both split/merge forks and 4-way crossings** — unified intersection treatment for every shared-road fork/rejoin (Y- and T-junctions) as well as figure-8 and circuit 4-way intersections.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces the messy visual overlap where two road ribbons split apart, merge together, or cross each other (such as jagged grass verge wedges poking into tarmac and solid white edge lines slicing diagonally across the road) with purpose-built 3D intersection geometry, authentic European road paint, and race-day wayfinding props.
- **Who Benefits**: Riders racing circuits, out-and-back stages, figure-8 loops, and imported GPX routes that reuse stretches of road—giving broadcast-quality visual realism and clear sightlines into upcoming turns.
- **Key Value**: Eliminates Z-fighting, stray edge lines, and intruding grass triangles at road splits while giving players unmistakable visual cues (curved fillets, painted chevrons, directional arrows, and light barriers) showing which way the stage goes on the current lap.

---

## 2. User Experience & Visual Design

### What the Rider Sees Approaching a Junction

1. **Split / Fork (Y- or T-Junction)**:
   - Ahead of the peloton, the road's solid white border curves smoothly outward into rounded asphalt fillets on both sides of the fork instead of cutting straight through the tarmac.
   - The grassy road verge stays cleanly outside the asphalt footprint—zero green triangles slicing across the lane.
   - Inside the acute V-pocket between the two diverging roads sits a crisp painted white **gore chevron island** (outlined triangle with diagonal hazard stripes), while a European **dashed continuity/yield line** cleanly frames the mouth of the branching leg.
   - Just beyond the fork nose stands a yellow-and-black **European race direction arrow board** pointing clearly down the active branch, paired with a row of **light galvanized race barriers** angled across the entrance of the closed leg.
2. **Merge / Rejoin**:
   - Approaching from a secondary loop back onto a shared trunk road, riders see a smooth rounded merge apron with dashed European give-way markings on the joining mouth and clear sightlines back into the main carriageway.
3. **4-Way Crossing**:
   - Instead of one ribbon awkwardly stepping vertically over the other with colliding lines, all four approaches meet flush on a single paved intersection plaza with four rounded corner fillets, dashed yield/stop bars on the cross-approaches, and race barriers + arrow signage channeling the peloton straight across while closing off the two perpendicular legs.
4. **Automatic Pass Switching (Multi-Lap / Reused Roads)**:
   - When the peloton returns to the exact same intersection later in the race to take the *other* branch (or cross on the perpendicular road), the direction arrow sign and light barriers automatically configure for the active pass—always blocking the closed leg and keeping the active race line 100% unobstructed.

### Visual Identity & Styling

- **Asphalt Continuity**: Intersection aprons sample the exact unstriped interior band of the active road surface (tarmac, cobbles, or regional sterrato) with matched roughness, fog integration, and polygon depth offset so the apron blends invisibly into every connecting leg with zero shimmer or seam.
- **European Road Paint**: Matte off-white road markings (`#e8ecf0` with subtle asphalt wear) rendered slightly above the apron surface so they remain razor-sharp at grazing broadcast angles without Z-fighting.
- **Grand Tour Wayfinding Props**:
  - *Direction Boards*: Composite metal signpost + high-contrast yellow board with crisp black directional chevrons, visible from 120m+ down the road.
  - *Light Barriers*: Multi-part galvanized steel frame with angled feet and a clean slim race-tape/event banner panel, pitched subtly to follow local road grade and grounded flush on the pavement.

---

## 3. Key Product Decisions & Trade-Offs

- **Unified Custom Apron Geometry vs. Patching Overlapping Ribbons**
  - *Chosen Approach*: Detect each junction hub and its outgoing legs analytically from the course spline, suppress the overlapping grassy verges inside the junction footprint, and drape a single custom-triangulated paved apron spanning all legs with smooth concave Bezier curb fillets.
  - *Why*: Simply hiding one ribbon leaves harsh cracks and missing triangles in the V-pocket; a dedicated polygonal apron seamlessly covers the overlapping zone, hides diagonal cross-cutting edge lines, and creates authentic curved road corners at any fork or crossing angle.
  - *Alternatives Considered*: Vertex-blending two overlapping ribbons with alpha transparency (creates soft muddy seams and cannot erase interior edge stripes cleanly).

- **Flush 4-Way Plaza vs. Stepped Overpass Lift**
  - *Chosen Approach*: At 4-way crossings, level both intersecting ribbons onto a shared hub altitude and cover the intersection box with a flush 4-corner paved apron, replacing the old vertical lift bump.
  - *Why*: Real road crossings are flat intersections rather than thin strips floating 2.5cm over one another; riders and bikes stay smoothly grounded with zero visual step.
  - *Alternatives Considered*: Keeping the `+2.5cm` vertical separation (leaves visible overlapping edge stripes and an unnatural lip).

- **Pre-Built Dual-Pass Prop Sets (Zero Per-Frame Allocations)**
  - *Chosen Approach*: Build lightweight pass-1 and pass-2 prop sub-groups once at course load for each reused junction and toggle `.visible` in the existing throttled distance-culling pass based on the active rider's course distance.
  - *Why*: Guarantees zero per-frame heap allocations, maintains locked 60fps performance, and ensures barriers never block the active peloton on either lap.
  - *Alternatives Considered*: Static barriers on only one leg (would force riders to clip directly through barriers on the second pass).

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### System Data Flow & Architecture

```
┌───────────────────────────────────────────────────────────────────────────┐
│                         Course Spline Analyzer                            │
│  • Detects shared-road fork/merge transitions (canonical <-> secondary)   │
│  • Clusters 4-way crossing hubs and computes all outgoing leg vectors     │
│  • Publishes RoadJunction3D[] descriptors + unified exclusion footprints  │
└───────────────┬─────────────────────────────┬─────────────────────────────┘
                │                             │
                ▼                             ▼
┌───────────────────────────────┐  ┌────────────────────────────────────────┐
│   Road Ribbon & Verge Filter  │  │    Scenery & Roadside Clutter Guard    │
│  • Suppresses interior verges │  │  • Extends road/junction exclusion     │
│    inside junction footprints │  │    footprint so zero trees, bushes,    │
│  • Pins dense rows across     │  │    rocks, poles, or walls spawn on     │
│    junction approach/exit     │  │    the paved intersection apron        │
└───────────────┬───────────────┘  └────────────────────────────────────────┘
                │
                ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                    Procedural Intersection Builder                        │
│  ┌──────────────────────┐  ┌─────────────────────┐  ┌──────────────────┐  │
│  │  Paved Apron & Curb  │  │  European Markings  │  │ Pass-Aware Props │  │
│  │  • Smooth Bezier     │  │  • Curved outer     │  │ • Yellow/black   │  │
│  │    corner fillets    │  │    edge stripes     │  │   chevron signs  │  │
│  │  • Unstriped surface │  │  • Y-fork gore      │  │ • Light barriers │  │
│  │    UVs + verge lip   │  │    chevron island   │  │   on closed legs │  │
│  │  • Fog & offset sync │  │  • Yield/stop bars  │  │ • Zero-GC toggle │  │
│  └──────────────────────┘  └─────────────────────┘  └──────────────────┘  │
└───────────────────────────────────────┬───────────────────────────────────┘
                                        │
                                        ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                 Scene Manager (Throttled Culling Tick)                    │
│  • Distance-culls distant intersection meshes identically to road chunks  │
│  • Updates active pass index per junction from focused rider distance     │
└───────────────────────────────────────────────────────────────────────────┘
```

### Core Data Model

- **`RoadJunction3D` Descriptor**:
  - `id`: Stable deterministic index for each detected intersection.
  - `kind`: `'fork'` (3-leg split/merge Y- or T-junction) or `'crossing'` (4-leg intersection).
  - `center`: World-space hub coordinates `(x, y, z)` and road surface normal `up`.
  - `radiusM`: Footprint radius enclosing the flared fillets and approach mouths (used for verge suppression, clutter exclusion, and distance culling).
  - `legs`: Ordered list of outgoing leg descriptors (horizontal unit direction, road half-width, road surface type, and whether the leg is open on Pass 1 vs. Pass 2).
  - `passSwitchDistM`: Midpoint course distance between Pass 1 and Pass 2 at this junction so switching the active race barriers and arrow signs is a single scalar comparison (`activeRiderDistM < passSwitchDistM`).

### Geometry & Rendering Constraints

- **Strictly Scoped to 3D Road & Scenery Layer**: Zero modifications to race physics, drafting, physiology, AI, or 2D rendering.
- **Full Atmospheric Fog Parity**: Every new apron, curb collar, road marking, arrow board, and barrier material explicitly sets `fog: true` and uses shared textures/materials disposed cleanly on course teardown.
- **Zero Per-Frame Heap Allocations**: All pass switching and camera-distance culling use pre-allocated state and simple boolean `.visible` toggles.
- **Automated Verification**: Extend the 3D terrain/road test suite with synthetic Y-split, T-merge, and figure-8 crossing courses verifying junction detection, apron geometry bounds, clutter exclusion, fog parity, and pass-aware barrier switching.
