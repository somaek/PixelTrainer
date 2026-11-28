# Shipped Base-Game Courses & Stage Races (`/src/courses`)

Drop any exported VeloPixel `.json` course or stage race file into this `/src/courses` folder (or upload a `.json` file via the AI Studio asset panel) and it will automatically be bundled and incorporated into the base game at build/startup time:

- **Single Race / Classic Courses (`*.route.json`)**: Any JSON file with `"kind": "velopixel-course-route"` (or a raw `CourseRoute` object) is automatically added to the base game's Single Race Course Directory and Route Studio.
- **Multi-Stage Races (`*.stage-race.json`)**: Any JSON file with `"kind": "velopixel-stage-race"` (or a raw `StageRaceDefinition` object) is automatically added to the base game's Stage Race Tour selector.

### How to Create New Base-Game `.json` Files
1. Open the in-game **GPX Route Studio** or **Stage Race Editor**.
2. Load a GPX file from the **Pro Bike Races (GitHub)** browser or upload a local `.gpx` file.
3. Customize road surfaces (`tarmac`, `cobbles`, `sterrato`), scenery themes, loop laps, feed zones, and KOM / Sprint banners.
4. Click **↓ Export .JSON** (or **↓ Export Tour .JSON**) and place the downloaded `.json` file into `/src/courses/`.
