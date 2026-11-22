# Custom Parallax Background Assets

Each route theme loads two seamlessly tiling PNG layers from `public/assets/backgrounds/<theme>/`:

- `far.png` — Distant mountains, skyline, or sea (`0.08×`–`0.10×` scroll speed)
- `mid.png` — Rolling foothills, trees, and landmarks (`0.34×` scroll speed)

## Available Theme Folders
- `classic/` — Classic European stage
- `alpine/` — High Alpine mountain pass
- `ardennes/` — Misty Ardennes forest hills
- `roubaix/` — Flanders cobbles & industrial horizon
- `strade/` — Tuscan cypress hills
- `coastal/` — Mediterranean coastal road
- `kyushu/` — Kyushu autumn terraces & Mt. Aso
- `gyeongnam/` — Tour de Gyeongnam / Geoje South Sea coast

## Editing Guidelines
1. **Transparency:** Keep the sky area transparent (RGBA `.png`) so the dynamic sky gradient, sun, clouds, and crossfades between course segments show through cleanly.
2. **Seamless Horizontal Edges:** Left (`x = 0`) and right (`x = width`) edges tile end-to-end as the peloton rides forward.
3. **Recommended Dimensions (scaled proportionally to viewport height, `imageSmoothingEnabled = false`):**
   - `far.png`: `720 × 260` px (bottom `~75 px` acts as a solid horizon apron below peaks so steep descents never reveal gaps).
   - `mid.png`: `720 × 220` px (bottom `~110 px` acts as solid hillside behind the road verge; trees/buildings sit in the middle band above it).
4. **Live Reload & Fallback:** Save over any `far.png` or `mid.png` and reload the browser to see your changes immediately. Deleting a file automatically falls back to the built-in procedural renderer for that layer.
