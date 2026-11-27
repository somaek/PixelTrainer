Please update the cycling roster balance in `rosterData.ts` and the phenotype bonus calculation logic in the physics/rider-stats engine. Keep our existing 4x CP sprint power cap untouched—do not modify sprint power capping or `sprintBonus` scaling.

### 1. Update `PHENOTYPE_RULES` in `rosterData.ts`
Make the following adjustments to prevent `GC` riders from out-aeroing pure specialists and to avoid over-penalizing explosive all-rounders who also time trial:
- **`gc`**: Change `cdaReduction` from `0.05` to `0` (GC riders who are strong against the clock already get aero bonuses via `time-trialist`).
- **`time-trialist`**: Change `wPrimeBonus` from `-0.15` to `-0.05`.

### 2. Update Multi-Phenotype Stacking Logic (Rider Stats / Physics Engine)
Locate where a rider's slash-separated `phenotype` tags are combined into active modifiers and update how bonuses stack:
- **`cdaReduction`**: Use the **maximum** single `cdaReduction` value across the rider's phenotypes instead of summing them (prevents multi-tag riders from stacking aero bonuses beyond pure TT/Track specialists).
- **`glycogenBonus` and `wPrimeBonus`**: Apply **diminishing returns based on tag order** instead of a raw additive sum so 4-tag riders don't become unbreakable compared to 1–2 tag specialists:
  - 1st phenotype: `100%` of its bonus
  - 2nd phenotype: `50%` of its bonus
  - 3rd phenotype: `25%` of its bonus
  - 4th phenotype: `15%` of its bonus
  - *(Note: If a tag has a negative modifier like `sprinter`'s `-0.15` glycogen or `time-trialist`'s `-0.05` W', apply the same positional weighting—or keep primary negative modifiers at 100%.)*
- **Weight-to-CdA Check**: Verify that the physics engine scales baseline frontal-area CdA realistically with `weightKg` so lightweight GC riders (e.g., 58–61 kg) aren't unfairly dropped on flat/rolling stages or flat TTs solely due to lower raw watts. Report the current CdA formula in your response before changing it if it already accounts for weight/height.

### 3. Update Specific Riders in `PRO_ROSTER` (`rosterData.ts`)
Apply these exact stat and phenotype adjustments (leave all other fields unchanged):

- **Tadej Pogačar** (`pro-tadej-poga-ar`): `criticalPower`: `440` → `434`
- **Mathieu van der Poel** (`pro-mathieu-van-der-poel`): `criticalPower`: `442` → `460`
- **Remco Evenepoel** (`pro-remco-evenepoel`): `criticalPower`: `398` → `406`
- **Wout van Aert** (`pro-wout-van-aert`): `phenotype`: `"Classics/Cross/Time Trialist"` → `"Classics/Cross/Sprinter/Time Trialist"`
- **Matteo Jorgenson** (`pro-matteo-jorgenson`): `criticalPower`: `412` → `432`, `weightKg`: `65` → `70`
- **Tobias Halland Johannessen** (`pro-tobias-halland-johannessen`): `criticalPower`: `396` → `388`
- **Filippo Ganna** (`pro-filippo-ganna`): `phenotype`: `"Time Trialist/Rouleur/Classics"` → `"Time Trialist/Track/Classics"`
- **Joshua Tarling** (`pro-joshua-tarling`): `criticalPower`: `466` → `474`
- **Max Walscheid** (`pro-max-walscheid`): `criticalPower`: `475` → `455`
- **Olav Kooij** (`pro-olav-kooij`): `criticalPower`: `405` → `412`
- **Primož Roglič** (`pro-primo-rogli-`): `phenotype`: `"GC/Climber"` → `"GC/Climber/Puncheur"`
- **João Almeida** (`pro-jo-o-almeida`): `phenotype`: `"GC/Climber"` → `"GC/Climber/Time Trialist"`
- **Thibau Nys** (`pro-thibau-nys`): `phenotype`: `"Puncheur"` → `"Puncheur/Cross"`

**Remove `Lead-out` from pure #1 sprinters** (so `Lead-out`'s `+0.10` glycogen bonus stops canceling out `Sprinter`'s `-0.15` glycogen penalty):
- **Jonathan Milan** (`pro-jonathan-milan`): `phenotype`: `"Sprinter/Track/Lead-out"` → `"Sprinter/Track"`
- **Tim Merlier** (`pro-tim-merlier`): `phenotype`: `"Sprinter/Cross/Lead-out"` → `"Sprinter/Cross"`
- **Dylan Groenewegen** (`pro-dylan-groenewegen`): `phenotype`: `"Sprinter/Lead-out"` → `"Sprinter"`

### 4. Optional Data Cleanup (`rosterData.ts`)
Many riders currently share the placeholder `"dob": "1999-05-15"` and `"age": 26` (including Tom Pidcock, Dylan Groenewegen, Stefan Küng, Marc Hirschi, Daniel Felipe Martínez, Derek Gee-West, Alex Aranburu, Michael Storer, Matteo Trentin, Bryan Coquard, and Domenico Pozzovivo). If age is used in Season mode, update at least those prominent riders with their real dates of birth and ages; otherwise leave placeholder DOBs alone for now.

### Constraints
- Do not change the existing `4x CP` sprint power cap or `sprintBonus` mechanics.
- Preserve all TypeScript interfaces, `TEAM_COLOR_PALETTES`, `NATIONALITY_FLAGS`, and all other rider definitions in `rosterData.ts`.