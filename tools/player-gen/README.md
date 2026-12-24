# Bailon — Offline Procedural Player Dataset Generator

Standalone zero-dependency Node.js CLI (`tools/player-gen/cli.mjs`) for building a procedural soccer player dataset (`data/players.json`). This pipeline is completely decoupled from both the Game Parts Tester (`app/`) and the future match runtime.

---

## Directory Layout & Versioning

- `countries.csv` *(versioned)* — Master table of the top-25 FIFA countries (`country_name`, `country_code`, `lang_code`, `wikidata_qid`, `avg_height_cm`) plus realistic per-country percentages for `skinColor` (`skin_veryLight`, `skin_light`, `skin_medium`, `skin_dark`) and `hairColor` (`hair_gray`, `hair_blonde`, `hair_lightBrown`, `hair_darkBrown`).
- `traits-probs.json` *(versioned)* — Declarative probabilities and mapping rules for mannequin dimensions, fake `heightCm` / `weightKg`, head features, `preferredFoot`, weight-correlated `strength` / `agility`, and the Gaussian total-star budget.
- `raw/` *(gitignored)* — Intermediate raw CSV files fetched online (`{CC}-names.csv` and `{lang}-nouns.csv`). Not committed to the repository.
- `models/` *(versioned)* — Lightweight compiled name models (`{CC}-first-names.json` and `{CC}-ngrams-probs.json`) trained offline from `raw/`.
- `data/players.json` *(versioned)* — Final tabular player dataset ready to be loaded by the game.

---

## Step-by-Step Pipeline

Run all commands from the repository root using Node.js 18+.

### 1. Fetch footballer names per country (Wikidata SPARQL)
```bash
node tools/player-gen/cli.mjs fetch-names
```
- Queries `https://query.wikidata.org/sparql` one country at a time for up to `1000` distinct male association football players (`P106 = Q937857`, `P21 = Q6581097`, `P27 = wikidata_qid`), using structured given/family names (`P735`/`P734`) with an automatic English-label split fallback.
- Saves `tools/player-gen/raw/{CC}-names.csv` (`first_name,family_name`).
- Existing files are skipped automatically so interrupted runs resume cleanly. Use `--force` to overwrite, or `--country IT,AR` to test a subset.

### 2. Fetch nouns per distinct language (Wiktionary API)
```bash
node tools/player-gen/cli.mjs fetch-nouns
```
- Queries `https://en.wiktionary.org/w/api.php` once per distinct `lang_code` in `countries.csv` (14 languages across the 25 countries), sampling evenly across the alphabet up to `1000` Latin-script nouns (or official Latin romanizations for `ar`, `ja`, `fa`, `ko`).
- Saves `tools/player-gen/raw/{lang}-nouns.csv` (`noun`).

### 3. Train & compile lightweight name models
```bash
node tools/player-gen/cli.mjs train-names
```
- Combines each country's `raw/{CC}-names.csv` and its language's `raw/{lang}-nouns.csv` into two compact JSON files under `tools/player-gen/models/`:
  - `{CC}-first-names.json`: empirical first-name piece-count distribution + piece frequency map.
  - `{CC}-ngrams-probs.json`: empirical surname piece-count distribution, surname-only `[minLen, maxLen]` bounds (5th–95th percentile, min 3), and a **trigram Markov transition table** (`^^` → `$`) weighted **70% surnames / 30% nouns**.

### 4. Generate `data/players.json`
```bash
node tools/player-gen/cli.mjs generate --count 2000 --seed 42
```
- Samples countries uniformly from `countries.csv`, generates `firstName` and `lastName` from `models/`, and samples all physical, aesthetic, and sport traits according to `traits-probs.json` and `countries.csv`.
- Prints summary statistics (total-star mean & std dev, left/right foot ratio, weight↔strength and weight↔agility correlations) plus 10 sample players.
- Useful flags:
  - `--country IT,BR` — restrict to specific countries
  - `--available-only` — generate using only countries whose compiled models already exist in `models/`
  - `--out path/to/file.json` — custom output path

You can also run all four phases end-to-end with:
```bash
node tools/player-gen/cli.mjs all
```

---

## Generated Player Schema (`data/players.json`)

Each entry in `players[]` has the following columns:

| Group | Columns | Generation Rule |
| :--- | :--- | :--- |
| **Identity** | `id`, `firstName`, `lastName`, `country` | Uniform country from `countries.csv`; empirical first name + trigram Markov surname |
| **Physique** | `totalHeight` (`XS..XL`), `hipRatio`, `shoulderWidth`, `pelvisWidth` (`S/M/L`) | `totalHeight`: `[pLow, pHigh]` linear ranges in `traits-probs.json` (`XS=[0.10,0.10]`, `S=[0.35,0.15]`, `L=[0.15,0.35]`, `XL=[0.10,0.10]`, with `M` completing `100%`) interpolated by normalized `avg_height_cm` from `countries.csv`; `hipRatio`, `shoulderWidth`, `pelvisWidth` uniform |
| **Fake Metrics** | `heightCm`, `weightKg` | `heightCm`: mannequin preset (`148..215 cm`) ± `4 cm` noise (clamped `[148, 215]`). `weightKg`: linear combination of `totalHeight` (50%), `shoulderWidth` (25%), `pelvisWidth` (25%) from `55 kg` (`XS/*/S/S`) to `120 kg` (`XL/*/L/L`) ± `3 kg` noise (clamped `[55, 120]`), independent of `hipRatio` |
| **Aesthetics** | `skinColor`, `hairColor`, `hair`, `beard`, `nose` | `skinColor` & `hairColor` (shared for hair & beard) from per-country percentages in `countries.csv`; `hair`, `beard`, `nose` uniform |
| **Sport** | `role`, `preferredFoot`, `strength`, `technique`, `speed`, `stamina`, `agility`, `intelligence` | `role`: `GK` (3%), `B` (37%), `M` (35%), `F` (25%). `preferredFoot`: 75% `right` / 25% `left`. Total 6-skill stars drawn from `N(18, 3.0)` clamped `[6, 30]`. `strength` (direct) and `agility` (inverse) follow weight-correlated star distributions (`50%` at weight-proportional star, `10%` at farthest star, linear decay in between). Remaining 4 skills sampled uniformly among all `{1..5}^4` tuples matching the remaining star budget |
