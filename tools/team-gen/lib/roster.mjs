/**
 * Club & national-team roster composition engine.
 *
 * Club rosters (16 unique players per club, disjoint across clubs):
 *  - Role quota: 2 GK, 5 B, 5 M, 4 F.
 *  - Assigns all GK slots first across clubs (shuffled round-robin) so rare GKs are balanced
 *    across tiers, then fills remaining 14 slots round-robin.
 *  - Per slot for a club of country c* and normalized internal tier L = (tier - 1) / 4:
 *      s* = clamp(round(N(mu(L), sigma^2)), 6, 30)
 *      p_local(L) = 0.75 - 0.25 * L
 *      Progressive symmetric window delta = 0, 1, 2, ... on (c, r), with country fallback.
 *  - Unique shirtNumber in [1..99] sampled uniformly per team.
 *
 * National-team rosters (16 players per nation, drawn from the full pool P):
 *  - Top players by total stars in each role (2 GK, 5 B, 5 M, 4 F) for that country.
 *  - Unique shirtNumber in [1..99] sampled uniformly per team.
 */

import { sampleNormal } from '../../player-gen/lib/csv.mjs';

export function computePlayerStars(player) {
  return (
    (Number(player.strength) || 0) +
    (Number(player.technique) || 0) +
    (Number(player.speed) || 0) +
    (Number(player.stamina) || 0) +
    (Number(player.agility) || 0) +
    (Number(player.intelligence) || 0)
  );
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function drawUniqueShirtNumber(freeNumbers, rng) {
  const idx = Math.floor(rng() * freeNumbers.length);
  const num = freeNumbers[idx];
  freeNumbers[idx] = freeNumbers[freeNumbers.length - 1];
  freeNumbers.pop();
  return num;
}

function makeFreeNumberPool(minNum = 1, maxNum = 99) {
  const pool = [];
  for (let n = minNum; n <= maxNum; n++) pool.push(n);
  return pool;
}

/**
 * Indexed mutable player pool partitioned by (role -> country -> stars -> Set<player>)
 * for fast O(delta) progressive-window extraction.
 */
class IndexedPlayerPool {
  constructor(players) {
    this.byRoleCountryStars = new Map(); // role -> Map<country, Map<stars, player[]>>
    this.byRoleCountryCount = new Map(); // role -> Map<country, count>
    this.byRoleStars = new Map();        // role -> Map<stars, player[]>
    this.byRoleCount = new Map();        // role -> count

    for (const p of players) {
      const role = p.role;
      const country = p.country;
      const stars = p._stars;

      if (!this.byRoleCountryStars.has(role)) {
        this.byRoleCountryStars.set(role, new Map());
        this.byRoleCountryCount.set(role, new Map());
        this.byRoleStars.set(role, new Map());
        this.byRoleCount.set(role, 0);
      }

      const cMap = this.byRoleCountryStars.get(role);
      if (!cMap.has(country)) cMap.set(country, new Map());
      const csMap = cMap.get(country);
      if (!csMap.has(stars)) csMap.set(stars, []);
      csMap.get(stars).push(p);

      const cCnt = this.byRoleCountryCount.get(role);
      cCnt.set(country, (cCnt.get(country) || 0) + 1);

      const rsMap = this.byRoleStars.get(role);
      if (!rsMap.has(stars)) rsMap.set(stars, []);
      rsMap.get(stars).push(p);

      this.byRoleCount.set(role, this.byRoleCount.get(role) + 1);
    }
  }

  #removePlayer(p) {
    const role = p.role;
    const country = p.country;
    const stars = p._stars;

    const csList = this.byRoleCountryStars.get(role)?.get(country)?.get(stars);
    if (csList) {
      const idx = csList.indexOf(p);
      if (idx >= 0) {
        csList[idx] = csList[csList.length - 1];
        csList.pop();
      }
    }
    const cCnt = this.byRoleCountryCount.get(role);
    if (cCnt) cCnt.set(country, Math.max(0, (cCnt.get(country) || 0) - 1));

    const rsList = this.byRoleStars.get(role)?.get(stars);
    if (rsList) {
      const idx = rsList.indexOf(p);
      if (idx >= 0) {
        rsList[idx] = rsList[rsList.length - 1];
        rsList.pop();
      }
    }
    this.byRoleCount.set(role, Math.max(0, (this.byRoleCount.get(role) || 0) - 1));
  }

  #extractFromStarMap(starMap, targetStars, minStars, maxStars, rng) {
    const maxDelta = Math.max(targetStars - minStars, maxStars - targetStars);
    for (let delta = 0; delta <= maxDelta; delta++) {
      const bucket = [];
      if (delta === 0) {
        const list = starMap.get(targetStars);
        if (list && list.length > 0) bucket.push(...list);
      } else {
        const lo = targetStars - delta;
        const hi = targetStars + delta;
        if (lo >= minStars) {
          const listLo = starMap.get(lo);
          if (listLo && listLo.length > 0) bucket.push(...listLo);
        }
        if (hi <= maxStars) {
          const listHi = starMap.get(hi);
          if (listHi && listHi.length > 0) bucket.push(...listHi);
        }
      }
      if (bucket.length > 0) {
        const chosen = bucket[Math.floor(rng() * bucket.length)];
        this.#removePlayer(chosen);
        return chosen;
      }
    }
    return null;
  }

  extract(country, role, targetStars, minStars, maxStars, rng) {
    const countryCount = this.byRoleCountryCount.get(role)?.get(country) || 0;
    if (countryCount > 0) {
      const starMap = this.byRoleCountryStars.get(role).get(country);
      const picked = this.#extractFromStarMap(starMap, targetStars, minStars, maxStars, rng);
      if (picked) return { player: picked, fallbackCountry: false };
    }

    // Fallback: relax country constraint, keep exact role and symmetric star window
    const roleCount = this.byRoleCount.get(role) || 0;
    if (roleCount > 0) {
      const starMap = this.byRoleStars.get(role);
      const picked = this.#extractFromStarMap(starMap, targetStars, minStars, maxStars, rng);
      if (picked) return { player: picked, fallbackCountry: true };
    }

    return null;
  }
}

/**
 * Populates rosters for all club stubs `{ id, country, _tier }` from the global player pool.
 * Mutates each club stub by setting `club.roster = [{ playerId, shirtNumber }, ...]`.
 */
export function composeClubRosters(clubStubs, allPlayers, countryCodes, teamCfg, rng) {
  const quota = teamCfg.rosterQuota || { GK: 2, B: 5, M: 5, F: 4 };
  const sCfg = teamCfg.rosterSampling || {};
  const muMin = sCfg.muMin ?? 11.0;
  const muMax = sCfg.muMax ?? 25.0;
  const sigma = sCfg.sigma ?? 3.0;
  const minStars = sCfg.starsMin ?? 6;
  const maxStars = sCfg.starsMax ?? 30;
  const localT1 = sCfg.localProbTier1 ?? 0.75;
  const localT5 = sCfg.localProbTier5 ?? 0.50;
  const numMin = teamCfg.shirtNumberRange?.min ?? 1;
  const numMax = teamCfg.shirtNumberRange?.max ?? 99;

  // Verify sufficient players exist per role before starting
  const roleNeeded = {};
  for (const [r, q] of Object.entries(quota)) {
    roleNeeded[r] = q * clubStubs.length;
  }
  const roleAvailable = {};
  const enriched = allPlayers.map((p) => {
    roleAvailable[p.role] = (roleAvailable[p.role] || 0) + 1;
    return { ...p, _stars: computePlayerStars(p) };
  });
  for (const [r, needed] of Object.entries(roleNeeded)) {
    const avail = roleAvailable[r] || 0;
    if (avail < needed) {
      throw new Error(
        `Insufficient players for role "${r}": need ${needed} for ${clubStubs.length} clubs, ` +
        `but data/players.json only has ${avail}. Regenerate data/players.json with a higher "${r}" share or larger --count.`
      );
    }
  }

  const pool = new IndexedPlayerPool(enriched);
  const states = clubStubs.map((club) => ({
    club,
    remainingRoles: { ...quota },
    freeNumbers: makeFreeNumberPool(numMin, numMax),
    roster: []
  }));

  let fallbackCountryCount = 0;

  const fillOneSlot = (st, forcedRole = null) => {
    const openRoles = forcedRole
      ? (st.remainingRoles[forcedRole] > 0 ? [forcedRole] : [])
      : Object.keys(st.remainingRoles).filter((r) => st.remainingRoles[r] > 0);
    if (openRoles.length === 0) return;

    const role = openRoles[Math.floor(rng() * openRoles.length)];
    const L = Math.max(0, Math.min(1, ((st.club._tier ?? 3) - 1) / 4));
    const mu = muMin + (muMax - muMin) * L;
    const sStar = Math.max(minStars, Math.min(maxStars, Math.round(mu + sigma * sampleNormal(rng))));

    const pLocal = localT1 + (localT5 - localT1) * L;
    let targetCountry = st.club.country;
    if (rng() >= pLocal && countryCodes.length > 1) {
      const foreign = countryCodes.filter((cc) => cc !== st.club.country);
      targetCountry = foreign[Math.floor(rng() * foreign.length)];
    }

    const res = pool.extract(targetCountry, role, sStar, minStars, maxStars, rng);
    if (!res) {
      throw new Error(`Unexpected pool exhaustion while filling role "${role}" for club ${st.club.id}`);
    }
    if (res.fallbackCountry) fallbackCountryCount++;

    const shirtNumber = drawUniqueShirtNumber(st.freeNumbers, rng);
    st.roster.push({ playerId: res.player.id, shirtNumber });
    st.remainingRoles[role]--;
  };

  // Phase A: assign all GK slots first across clubs (shuffled round-robin) for balanced GK distribution
  const gkRounds = quota.GK || 0;
  for (let round = 0; round < gkRounds; round++) {
    const order = shuffleInPlace([...states], rng);
    for (const st of order) fillOneSlot(st, 'GK');
  }

  // Phase B: assign all remaining outfield slots round-robin across clubs
  const outfieldRounds = (quota.B || 0) + (quota.M || 0) + (quota.F || 0);
  for (let round = 0; round < outfieldRounds; round++) {
    const order = shuffleInPlace([...states], rng);
    for (const st of order) fillOneSlot(st, null);
  }

  // Sort each roster neatly by shirtNumber ascending for clean output
  for (const st of states) {
    st.roster.sort((a, b) => a.shirtNumber - b.shirtNumber);
    st.club.roster = st.roster;
  }

  return { fallbackCountryCount };
}

/**
 * Composes a national-team roster by picking the highest-star players of `countryCode`
 * from the full pool P according to `rosterQuota` (2 GK, 5 B, 5 M, 4 F).
 */
export function composeNationalTeamRoster(countryCode, allPlayers, teamCfg, rng) {
  const quota = teamCfg.rosterQuota || { GK: 2, B: 5, M: 5, F: 4 };
  const numMin = teamCfg.shirtNumberRange?.min ?? 1;
  const numMax = teamCfg.shirtNumberRange?.max ?? 99;
  const freeNumbers = makeFreeNumberPool(numMin, numMax);

  const byRole = new Map();
  for (const p of allPlayers) {
    if (p.country !== countryCode) continue;
    if (!byRole.has(p.role)) byRole.set(p.role, []);
    byRole.get(p.role).push({ id: p.id, stars: computePlayerStars(p), tie: rng() });
  }

  const roster = [];
  for (const [role, count] of Object.entries(quota)) {
    const candidates = byRole.get(role) || [];
    candidates.sort((a, b) => (b.stars - a.stars) || (b.tie - a.tie));
    if (candidates.length < count) {
      throw new Error(
        `National team ${countryCode} needs ${count} "${role}" players, but only ${candidates.length} exist in data/players.json.`
      );
    }
    for (let i = 0; i < count; i++) {
      roster.push({
        playerId: candidates[i].id,
        shirtNumber: drawUniqueShirtNumber(freeNumbers, rng)
      });
    }
  }

  roster.sort((a, b) => a.shirtNumber - b.shirtNumber);
  return roster;
}
