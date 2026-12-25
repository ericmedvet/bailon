# Bailon — Offline Procedural Team Dataset Generator

Standalone zero-dependency Node.js CLI (`tools/team-gen/cli.mjs`) for generating **club teams** (10 per country across internal tiers 1–5) and **national teams** (1 per country) for the top-25 FIFA nations, persisting the resulting dataset to `data/teams.json`.

---

## Directory Layout & Versioning

- `team-config.json` *(versioned)* — Declarative probabilities and rules: clubs per country (`10`), internal tier distribution, roster quota (`2 GK, 5 B, 5 M, 4 F`), star-budget Gaussian `mu(L)` / `sigma`, local-player probability `p_local(L)`, kit probabilities (`7` shirt models, `shorts` 75% `long` / 25% `short`, `socks` 75% `long` / 25% `short`), and 4-layer crest options.
- `club_affixes.json` *(versioned)* — Country-scoped club prefixes/suffixes (`name`, `acronym`, `countries`, `is_prefix`, `is_suffix`, `is_club_type`).
- `national_teams.json` *(versioned)* — Romanized native names and real `kit1`/`kit2` presets for all 25 FIFA nations.
- `raw/` *(gitignored)* — Intermediate raw CSVs fetched from Wikidata (`{CC}-clubs.csv` and `{CC}-places.csv`).
- `models/` *(versioned)* — Compiled trigram Markov club-name models (`{CC}-club-ngrams.json`).
- `data/teams.json` *(versioned)* — Generated clubs + national teams dataset.

---

## Step-by-Step Pipeline

Run all commands from the repository root using Node.js 18+.

> **Prerequisite:** `data/players.json` must contain enough players for every role across all clubs (`250` clubs × `{2 GK, 5 B, 5 M, 4 F}` requires at least `500 GK`, `1250 B`, `1250 M`, `1000 F`, e.g. `5000` players with `roleProbs` `GK: 0.13, B: 0.31, M: 0.31, F: 0.25`).

### 1. Fetch real football club names per country (Wikidata SPARQL)
```bash
node tools/team-gen/cli.mjs fetch-clubs
```
- Queries `https://query.wikidata.org/sparql` one country at a time for up to `100` association football clubs (`P31 = Q476028`, `P17 = country QID`, automatically using `Q55` for `NL` and `Q35` for `DK`).
- Saves `tools/team-gen/raw/{CC}-clubs.csv`. Skips existing files unless `--force` is passed.

### 2. Fetch minor settlement names per country (Wikidata SPARQL)
```bash
node tools/team-gen/cli.mjs fetch-places
```
- Queries Wikidata for up to `1000` villages/towns/municipalities/settlements per country (filtering digits and non-Latin labels).
- Saves `tools/team-gen/raw/{CC}-places.csv`.

### 3. Train & compile club-name Markov models
```bash
node tools/team-gen/cli.mjs train-names
```
- Strips club affixes and founding years/digits from `raw/{CC}-clubs.csv`, combines cleaned club base names (`25%`) with `raw/{CC}-places.csv` (`75%`), and writes lightweight trigram Markov models to `tools/team-gen/models/{CC}-club-ngrams.json`.

### 4. Generate `data/teams.json`
```bash
node tools/team-gen/cli.mjs generate --seed 42
```
- Generates `250` clubs + `25` national teams (`275` total) using `data/players.json`.
- Prints verification statistics per internal tier (average roster stars & local-player share), national-team average stars, and sample clubs.
- Useful flags: `--country IT,ES`, `--available-only`, `--seed N`, `--out path/to/teams.json`.

You can also run all four phases end-to-end with:
```bash
node tools/team-gen/cli.mjs all
```

---

## Generated Team Schema (`data/teams.json`)

Each entry in `teams[]` has the following fields (note: internal `tier` is used only during club roster generation and is **not** persisted in `data/teams.json`):

| Field | Description |
| :--- | :--- |
| `id` | `CLB_{CC}_{NN}` for clubs, `NAT_{CC}` for national teams |
| `type` | `'club'` or `'national_team'` |
| `fullName` / `shortName` | Clubs: `[prefix] + markovBase + [suffix]` (non-redundant `is_club_type`, acronyms in `shortName`). National teams: romanized native country name |
| `country` | ISO alpha-2 country code from `tools/player-gen/countries.csv` |
| `kit1` / `kit2` | `{ shirt: { model, colors }, shorts: { model, color }, socks: { model, color } }` using `app/config.js` model keys & `kitPalette` color IDs (no `col_num` stored — computed automatically by max WCAG contrast). For clubs: `<= 3` distinct textile colors per kit, and `kit2` uses strictly disjoint colors from `kit1` |
| `crest` | Structured parameters only (no SVG string). Clubs: `{ type: 'procedural', shape, pattern, border, colors: [c1, c2, c3], charge: { kind, text, icon, badge } }`. National teams: `{ type: 'flag', country }` |
| `roster` | `16` entries `{ playerId, shirtNumber }` (`2 GK, 5 B, 5 M, 4 F`; unique `shirtNumber` in `1..99`; unique `playerId` disjoint across clubs; top stars per role for national teams) |
