# CPU-vs-CPU Playability Evaluation Experiment — Formal Protocol

## 1. Objective
Evaluate the gameplay realism, balance, and skill-sensitivity of the full 11 vs. 11 **CPU-vs-CPU** simulation across systematic variations of selected gameplay/AI parameters, using an offline headless Monte Carlo campaign.

The experiment is designed to answer two quantitative questions for each candidate parameter configuration $\boldsymbol{\theta}$:
1. **Baseline realism ($\Delta \approx 0$):** Do evenly matched teams produce realistic distributions of possession, territorial barycenter, short/long/first-touch passing volume & accuracy, shots, and goals?
2. **Skill discriminability (monotonicity in $\Delta$):** Does a stronger team — by CPU decision skill, by player squad ratings, or by both — systematically achieve higher possession, a more advanced territorial barycenter, lower pass error rates, more shots on target, and more goals?

---

## 2. Experimental Design

### 2.1 Parameter Grid
Let $\mathbf{p} = (p_1, \dots, p_k)$ be the subset of $k$ gameplay/AI parameters under investigation (all remaining simulation parameters held fixed at their baseline `Config` values). Each parameter $p_j$ is assigned a discrete 3-level domain:
$$\Theta_j = \{p_j^{\text{low}},\; p_j^{\text{mid}},\; p_j^{\text{high}}\}, \quad j = 1, \dots, k.$$

The full-factorial configuration grid is:
$$\mathcal{G} = \Theta_1 \times \Theta_2 \times \dots \times \Theta_k, \qquad |\mathcal{G}| = 3^k.$$
*(For large parameter sets, screening may be executed in staged sub-grids of size $k \in \{2, 3, 4\}$ before running targeted interaction grids.)*

### 2.2 Episode Sampling Protocol
For every configuration $\boldsymbol{\theta} \in \mathcal{G}$, run $N$ independent match episodes $e \in \{1, \dots, N\}$ under deterministic PRNG seeding:
$$s(\boldsymbol{\theta}, e) = \operatorname{hash}(\text{seed}_{\text{exp}},\; \operatorname{idx}(\boldsymbol{\theta}),\; e).$$

Each episode $e$ is initialized as follows:
1. **Teams:** Sample an ordered pair of distinct teams $(A_e, B_e)$ uniformly without replacement from `data/teams.json` (clubs and/or national teams; filter policy recorded in run metadata). For each team, select an active starting XI matching its formation (`1 GK` + `10` outfield players by role `B`/`M`/`F`) from its 16-player roster, loading all physical and 6-skill sport ratings from `data/players.json`.
2. **CPU skill levels:** Sample independent integer CPU skill ratings uniformly:
   $$c_{A,e},\; c_{B,e} \stackrel{\text{i.i.d.}}{\sim} \mathcal{U}\{1, 2, 3, 4, 5\}.$$
3. **Orientation & kick-off:** Team $A$ attacks $+X$ ($\text{side}_A = +1$), Team $B$ attacks $-X$ ($\text{side}_B = -1$). Initial kick-off team is sampled uniformly from $\{A, B\}$ (or alternated by parity of $e$).
4. **Match execution:** Simulate at fixed timestep $\Delta t$ (canonical `1/60 s`) for fixed simulated match duration $T_{\text{match}}$ (in seconds), enforcing basic match rules:
   - Goal detection and center-spot kick-off restarts (with opponent clearance and own-half constraints).
   - Sideline/endline out-of-bounds detection and minimal restarts (throw-in, goal kick, corner kick) initiated from `Sb` with opponent clearance constraints on all off-ball agents.

---

## 3. Team Strength Indices ("Values") and $\Delta$-Values (X-Axes)

For every episode $e$ and each team $X \in \{A, B\}$ (with opponent $\bar{X}$), define two normalized scalar strength indices in $[0, 1]$:

1. **Normalized CPU Skill Value:**
   $$v^{\text{cpu}}_X = \frac{c_X - 1}{4} \in [0, 1].$$

2. **Normalized Squad Star Value:**
   Let $\mathcal{R}^{\text{XI}}_X$ be team $X$'s active 11-player lineup and $r_{p,m} \in \{1, \dots, 5\}$ be player $p$'s rating on sport skill $m \in \{\text{STR}, \text{TEC}, \text{SPD}, \text{STA}, \text{AGI}, \text{INT}\}$. Define team $X$'s starting-XI star total:
   $$S_X = \sum_{p \in \mathcal{R}^{\text{XI}}_X} \sum_{m=1}^{6} r_{p,m} \in [66, 330].$$
   Normalize $S_X$ linearly over the dataset empirical range $[S_{\min}, S_{\max}]$ across all eligible teams in `data/teams.json`:
   $$v^{\text{stars}}_X = \frac{S_X - S_{\min}}{S_{\max} - S_{\min}} \in [0, 1].$$
   *(Alternative fixed theoretical normalization $\frac{S_X - 66}{264}$ may be logged alongside $v^{\text{stars}}_X$; $S_{\min}, S_{\max}$ are recorded in run metadata.)*

From these two indices, compute **three relative strength differentials ($\Delta$-values)** for each team observation $(e, X)$:
$$\Delta_{\text{cpu}}(X) = v^{\text{cpu}}_X - v^{\text{cpu}}_{\bar{X}} \in [-1, +1],$$
$$\Delta_{\text{stars}}(X) = v^{\text{stars}}_X - v^{\text{stars}}_{\bar{X}} \in [-1, +1],$$
$$\Delta_{\text{tot}}(X) = \Delta_{\text{cpu}}(X) + \Delta_{\text{stars}}(X) \in [-2, +2].$$

Each episode yields two paired team rows $(e, A)$ and $(e, B)$ satisfying $\Delta_\bullet(B) = -\Delta_\bullet(A)$, producing $2N$ observations per parameter configuration $\boldsymbol{\theta}$.

---

## 4. Monitored Per-Team Match Metrics (Y-Axes)

All metrics below are computed independently for each team $X \in \{A, B\}$ over live-play ticks ($t \in \mathcal{T}_{\text{live}}$, excluding dead-ball restart pauses).

### 4.1 Event Definitions
- **Pass event:** Any kick executed with action `pass` by a player $p \in X$.
  - **Height class:** **Low pass** if `loftFactor < 0.5`; **High pass** if `loftFactor >= 0.5`.
  - **First-touch flag:** `true` iff executed via `firstTouch` kick mode (`S->S`, `W->W`, `J->J`, `R->R`).
  - **Pass outcome:** Resolved at the first subsequent ball termination event after launch:
    - *Completed:* controlled or first-touch kicked by a teammate $p' \in X$ ($p' \neq p$) before any opponent contact, out-of-bounds, or goal.
    - *Failed:* controlled, deflected into possession, or first-touch kicked by an opponent $q \in \bar{X}$, or ball exits pitch bounds / enters either goal.
- **Shot event:** Any kick executed with action `shoot` by a player $p \in X$.
  - **On target:** Ball enters the opponent goal, strikes the opponent goal post/crossbar, or is saved/intercepted by the opponent goalkeeper while on a trajectory intersecting the opponent goal frame ($|z| \le W_{\text{goal}}/2,\; y \le H_{\text{goal}}$ at $x = \text{side}_X \cdot L/2$).
  - **Off target:** All other shot events.

### 4.2 Core Metrics (11 Primary Metrics)

| # | Metric ID | Formal Definition | Unit / Range |
|---|---|---|---|
| 1 | `possession_pct` | $100 \cdot \dfrac{\sum_{t \in \mathcal{T}_{\text{live}}} \mathbb{1}[\text{poss}(t) = X]}{|\mathcal{T}_{\text{live}}|}$ | `%` $[0, 100]$ |
| 2 | `ball_barycenter_u` | Mean team-normalized longitudinal ball coordinate while in possession of $X$: $\dfrac{1}{|\mathcal{T}_{X}|} \sum_{t \in \mathcal{T}_{X}} \dfrac{x_b(t)\cdot \text{side}_X}{L/2}$ (`-1` own goal, `0` midfield, `+1` opp. goal) | `[-1, +1]` |
| 3 | `low_passes_count` | Total number of low passes attempted by team $X$ | count $\ge 0$ |
| 4 | `high_passes_count` | Total number of high (lofted) passes attempted by team $X$ | count $\ge 0$ |
| 5 | `low_passes_fail_pct` | $100 \cdot \dfrac{\text{failed low passes by } X}{\text{low\_passes\_count}}$ (`null` if denominator $= 0$) | `%` $[0, 100]$ |
| 6 | `high_passes_fail_pct` | $100 \cdot \dfrac{\text{failed high passes by } X}{\text{high\_passes\_count}}$ (`null` if denominator $= 0$) | `%` $[0, 100]$ |
| 7 | `first_touch_pass_pct` | $100 \cdot \dfrac{\text{first-touch passes by } X}{\text{low\_passes\_count} + \text{high\_passes\_count}}$ (`null` if $0$ passes) | `%` $[0, 100]$ |
| 8 | `first_touch_fail_pct` | $100 \cdot \dfrac{\text{failed first-touch passes by } X}{\text{first-touch passes by } X}$ (`null` if $0$ first-touch) | `%` $[0, 100]$ |
| 9 | `shots_on_target` | Number of on-target shots by team $X$ | count $\ge 0$ |
| 10 | `shots_off_target` | Number of off-target shots by team $X$ | count $\ge 0$ |
| 11 | `goals` | Goals scored by team $X$ (credited to $X$ when ball crosses opponent goal line inside frame) | count $\ge 0$ |

### 4.3 Secondary Diagnostic Metrics (Optional)
Recorded alongside the core metrics at negligible overhead to diagnose edge-case behavior:
- `out_of_bounds_count`: restarts conceded by team $X$ sending the ball across touchlines/endlines.
- `gk_saves`: opponent on-target shots stopped or parried by team $X$'s goalkeeper.
- `tackles_won`: standing/slide tackles by team $X$ that directly win possession or dislodge the ball.
- `falls_count`: total mannequin falls (`GB`/`GF`) incurred by team $X$.

---

## 5. Analysis & Visualization Protocol

### 5.1 Raw Data Schema
Every episode exports two flat records (one for Team $A$, one for Team $B$) to JSONL/CSV containing:
- Run & config identifiers: `experiment_id`, `config_id`, parameter values $(p_1, \dots, p_k)$, `episode`, `seed`.
- Team & strength metadata: `team_id`, `opp_team_id`, `formation`, `cpu_level`, `opp_cpu_level`, `squad_stars`, `opp_squad_stars`, `delta_cpu`, `delta_stars`, `delta_tot`.
- All 11 core metrics (plus secondary diagnostics).

### 5.2 Scatter Plot Matrix (3 Plots per Metric)
For each parameter configuration $\boldsymbol{\theta} \in \mathcal{G}$ (and optionally color-coded / faceted across the 3 levels of a single swept parameter $p_j$ while fixing others) and for each metric $m \in \{1, \dots, 11\}$, generate **3 scatter plots**:
1. **$m$ vs. $\Delta_{\text{cpu}}$** — isolates sensitivity to CPU decision skill.
2. **$m$ vs. $\Delta_{\text{stars}}$** — isolates sensitivity to player/squad sport ratings.
3. **$m$ vs. $\Delta_{\text{tot}}$** — captures combined skill + squad strength dominance.

Each scatter plot overlays:
- All $2N$ team observations (with light alpha transparency to reveal density);
- Binned mean curve and ordinary least-squares linear trendline $\hat{y} = \alpha + \beta x$;
- Summary annotations: overall mean $\mu$, standard deviation $\sigma$, neutral-match intercept $\alpha$ (value at $\Delta = 0$), slope $\beta$, Pearson $r$, and Spearman rank correlation $\rho$.

---

## 6. Reproducibility Checklist
Every experimental run must persist a companion `manifest.json` containing:
1. Exact repository git commit SHA and Bailon version string.
2. SHA-256 hashes of `data/teams.json` and `data/players.json` (plus empirical $S_{\min}, S_{\max}$).
3. Complete snapshot of baseline `Config` parameters alongside the swept grid $\mathcal{G}$.
4. Simulation invariants: $\Delta t$, $T_{\text{match}}$, $N$, PRNG algorithm & master `seed_exp`, and team-sampling filter (clubs / nationals / all).
5. Execution runtime environment (Node.js version, worker count, wall-clock duration).
