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
- `croatia/` — CRO Race Adriatic coast & karst peaks
- `poyang/` — Tour of Poyang Lake, Lushan peaks, tea terraces & Hui villages
- `poland/` — Tour of Poland Tatra peaks, medieval castle, Zakopane chalets & golden wheat
- `france/` — Tour de France Femmes Mont Ventoux, Burgundy vineyards, lavender & sunflowers
- `middleeast/` — Arabian golden desert dunes, AlUla sandstone mesas & distant desert ridges

## Editing Guidelines
1. **Transparency:** Keep the sky area transparent (RGBA `.png`) so the dynamic sky gradient, sun, clouds, and crossfades between course segments show through cleanly.
2. **Seamless Horizontal Edges:** Left (`x = 0`) and right (`x = width`) edges tile end-to-end as the peloton rides forward.
3. **Dimensions & Scaling (both standard pixel art and high-res canvases supported):**
   - **Standard 1:1 Pixel Art:**
     - `far.png`: `~720 × 260` px (bottom `~75 px` acts as a solid horizon apron below peaks).
     - `mid.png`: `~720 × 220` px (bottom `~110 px` acts as solid hillside behind the road verge).
   - **High-Resolution / 4x Pixel Art (e.g. 3168 × 1000 px):**
     - You can create art on wider or higher-resolution canvases (e.g. `3168 × 1000` px for `mid.png` or `3168 × 1040` px for `far.png`).
     - The engine automatically detects high-res assets and scales them proportionally to fit the respective horizon band (`260` for `far`, `220` for `mid` at 540p viewport reference) while preserving your custom aspect ratio and details.
   - **Width:** Any width works! Just ensure the left and right edges tile seamlessly when repeating horizontally.
4. **Live Reload & Fallback:** Save over any `far.png` or `mid.png` and refresh the browser to see your changes immediately. Deleting a file automatically falls back to the built-in procedural renderer for that layer.
