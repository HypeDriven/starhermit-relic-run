// Relic Run - deterministic rules engine.
// Pure module: no DOM, no THREE, no timers. Everything is integer math so
// replays are bit-exact across platforms.

export const SCHEMA_VERSION = 2;
export const TICKS_PER_SECOND = 30;
export const UNITS_PER_CELL = 24;

// --- seeded PRNG (mulberry32) ------------------------------------------------
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// --- tuning constants ---------------------------------------------------------
export const LANES = 3;
// jump/slide cover a fixed distance in cells, converted to ticks at the
// current speed so higher speeds stay fair and deterministic.
export const JUMP_DISTANCE_UNITS = 3 * UNITS_PER_CELL;
export const SLIDE_DISTANCE_UNITS = 3 * UNITS_PER_CELL;
export const STUN_TICKS = 12;   // invulnerability after hitting a barrier
export const BRANCH_WINDOW_CELLS = 6; // decision window opens this many cells before the fork
export const MAX_HEARTS = 3;
export const FRAGMENT_POINTS = 25;
export const SET_BONUS_POINTS = 100;
export const SET_SIZE = 3;
export const BURST_CELLS = 8;        // length of a speed burst
export const BURST_FACTOR = 2;       // speed multiplier while bursting
export const MAGNET_CELLS = 10;      // length of a fragment magnet
export const CART_FACTOR_NUM = 3;    // cart stretch speed = base * 3 / 2
export const CART_FACTOR_DEN = 2;
export const CART_CELLS = 12;        // length of a marked cart stretch
export const LINE_LEAD_CELLS = 3;    // marked cells before a line drop's gap
export const LINE_GAP_CELLS = 5;     // length of the gap a line drop crosses
export const LINE_JUMP_UNITS = 9 * UNITS_PER_CELL; // a marked jump carries this far
export const DISTRICT_CELLS = 30;    // length of a ruin district
export const DISTRICT_KINDS = Object.freeze(['snow', 'cliff', 'hot']);
export const DEFAULT_FORK_WINDOW = 6;
const PURSUER_START = 3 * UNITS_PER_CELL;
const PURSUER_MAX = 5 * UNITS_PER_CELL;
const EVADE_GAIN = UNITS_PER_CELL + 6;
const HIT_LOSS = 2 * UNITS_PER_CELL + 6;

export const ACTIONS = Object.freeze(['left', 'right', 'jump', 'slide']);

// --- course generation --------------------------------------------------------
// A course is a flat array of cells. Each cell:
//   { gap, low, relicLane (-1 none, 0..2), relicSet (0..2), branch (0 none, else span length) }
// Branches: when the player approaches a branch cell, left/right choose the
// route for the next `branch` cells: left = safe route, right = risk route
// (x2 fragment value). Generation guarantees hazards are clearable.

export function defaultGenOpts() {
  return {
    length: 220,        // cells
    speed: 12,          // units per tick (UNITS_PER_CELL=24 -> 0.5 cell/tick)
    timeLimitTicks: 30 * 120,
    gapRate: 0.05,
    lowRate: 0.07,
    relicRate: 0.35,
    branchCount: 3,
    riskGapRate: 0.10,
    riskLowRate: 0.12,
    hearts: MAX_HEARTS,
    mechanics: { turn: true, jump: true, slide: true, collect: true },
  };
}

function emptyCell() {
  return { gap: false, low: false, relicLane: -1, relicSet: 0, branch: 0 };
}

export function generateCourse(seed, opts = {}) {
  const o = Object.assign(defaultGenOpts(), opts);
  const length = Math.max(20, Math.min(2000, o.length | 0));
  const rng = mulberry32((seed ^ 0x9e3779b9) >>> 0); // rules content stream
  const cells = new Array(length);
  for (let i = 0; i < length; i++) cells[i] = emptyCell();

  // place branches first so hazard spacing accounts for them
  const branchSpan = 24;
  const branches = [];
  if (o.mechanics.turn !== false && o.branchCount > 0) {
    const usable = length - 40;
    for (let b = 0; b < o.branchCount; b++) {
      const at = 20 + Math.floor(rng() * usable);
      if (branches.some((x) => Math.abs(x - at) < branchSpan + 8)) continue;
      branches.push(at);
      cells[at].branch = branchSpan;
    }
  }
  branches.sort((a, b) => a - b);

  const minHazardGap = 5; // cells between hazards so jump/slide always fit
  const blocked = new Set();
  for (const b of branches) for (let i = b - BRANCH_WINDOW_CELLS - 2; i <= b + 2; i++) blocked.add(i);
  let lastHazard = 2;
  for (let i = 4; i < length - 2; i++) {
    if (blocked.has(i)) continue;
    if (i - lastHazard < minHazardGap) continue;
    const inRiskSpan = branches.some((b) => i > b && i <= b + branchSpan);
    const gr = inRiskSpan ? o.riskGapRate : o.gapRate;
    const lr = inRiskSpan ? o.riskLowRate : o.lowRate;
    const r = rng();
    if (o.pursuer !== true && o.mechanics.jump !== false && r < gr) {
      cells[i].gap = true;
      lastHazard = i;
    } else if (o.pursuer !== true && o.mechanics.slide !== false && r < gr + lr) {
      cells[i].low = true;
      lastHazard = i;
    } else if (o.mechanics.collect !== false && rng() < o.relicRate) {
      cells[i].relicLane = Math.floor(rng() * LANES);
      cells[i].relicSet = Math.floor(rng() * SET_SIZE);
    }
  }
  if (o.pursuer === true) {
    // Space the chase's obstacles so each clean dodge earns enough lead to reach the next.
    for (const [i, type] of [[12, 'low'], [21, 'gap'], [31, 'low'], [42, 'branch'], [54, 'gap'], [64, 'low'], [73, 'gap'], [82, 'low'], [90, 'gap']]) {
      if (i >= length - 2) break;
      cells[i][type] = type === 'branch' ? 10 : true;
      cells[i].relicLane = -1;
    }
  }
  placeDistricts(cells, o, seed);
  // Burst lanes are opt-in (burstCount > 0) and drawn from their own PRNG
  // stream, so every existing course, seed and replay is unchanged. A pickup is
  // only placed where the whole burst stretch (and a margin) is hazard-free.
  const bursts = Math.max(0, Math.min(20, o.burstCount | 0));
  if (bursts > 0 && o.pursuer !== true) {
    const brng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
    const clearAhead = BURST_CELLS + 8;
    for (let n = 0, tries = 0; n < bursts && tries < bursts * 20; tries++) {
      const at = 6 + Math.floor(brng() * Math.max(1, length - 6 - clearAhead - 2));
      const lane = Math.floor(brng() * LANES);
      let ok = at + clearAhead < length - 2 && cells[at].burstLane === undefined;
      for (let i = at - 2; ok && i <= at + clearAhead; i++) {
        const c = cells[i];
        if (!c || c.gap || c.low || c.branch || c.burstLane !== undefined || c.magnetLane !== undefined || c.cart || c.line) ok = false;
        // keep the fork decision window clear of a burst
        if (c && cells[i + BRANCH_WINDOW_CELLS] && cells[i + BRANCH_WINDOW_CELLS].branch) ok = false;
      }
      if (!ok) continue;
      cells[at].burstLane = lane;
      n++;
    }
  }
  placeCarts(cells, o, seed);
  placeLines(cells, o, seed);
  placeMagnets(cells, o, seed);
  return { seed: seed >>> 0, cells, opts: o };
}

// --- state --------------------------------------------------------------------

// --- optional set pieces ---------------------------------------------------------
// Every one is opt-in (a count above 0) and draws from its own PRNG stream, so
// courses, seeds and replays without them are unchanged.
const count = (v, max) => Math.max(0, Math.min(max, v | 0));
const clearOf = (cells, from, to) => {
  for (let i = from; i <= to; i++) {
    const c = cells[i];
    if (!c || c.gap || c.low || c.branch || c.burstLane !== undefined || c.magnetLane !== undefined || c.cart || c.line) return false;
  }
  return true;
};
const nearFork = (cells, from, to) => {
  for (let i = Math.max(0, from); i <= Math.min(cells.length - 1, to + BRANCH_WINDOW_CELLS + 12); i++) if (cells[i].branch) return true;
  return false;
};

// Districts: spans that change which hazard is common. snow: barriers (gaps
// become barriers); cliff: gaps (barriers become gaps); hot: both, denser.
function placeDistricts(cells, o, seed) {
  const n = count(o.districtCount, 8);
  if (!n || o.pursuer === true) return;
  const kinds = Array.isArray(o.districtKinds) && o.districtKinds.length ? o.districtKinds.filter((k) => DISTRICT_KINDS.includes(k)) : DISTRICT_KINDS;
  if (!kinds.length) return;
  const rng = mulberry32((seed ^ 0x2d4c9b17) >>> 0);
  const jump = o.mechanics.jump !== false, slide = o.mechanics.slide !== false;
  const len = cells.length;
  const slot = Math.floor((len - 12) / n);
  if (slot < 8) return;
  for (let d = 0; d < n; d++) {
    const kind = kinds[Math.floor(rng() * kinds.length)];
    const span = Math.min(DISTRICT_CELLS, slot - 2);
    const from = 8 + d * slot + Math.floor(rng() * Math.max(1, slot - span - 1));
    const to = Math.min(len - 3, from + span - 1);
    let last = -99;
    for (let i = from; i <= to; i++) {
      const c = cells[i];
      c.district = kind;
      if (c.branch) continue;
      if (kind === 'snow' && c.gap && slide) { c.gap = false; c.low = true; }
      else if (kind === 'cliff' && c.low && jump) { c.low = false; c.gap = true; }
      else if (kind === 'hot' && !c.gap && !c.low && c.relicLane < 0 && jump && slide && i - last >= 5 && rng() < 0.22) {
        let near = false;
        for (let j = i - 4; j <= i + 4; j++) if (cells[j] && (cells[j].gap || cells[j].low || cells[j].branch)) near = true;
        if (!near && !nearFork(cells, i - BRANCH_WINDOW_CELLS - 2, i)) { if (rng() < 0.5) c.gap = true; else c.low = true; }
      }
      if (c.gap || c.low) last = i;
    }
  }
}

// Cart stretches: CART_CELLS marked cells that carry the runner faster.
function placeCarts(cells, o, seed) {
  const n = count(o.cartCount, 6);
  if (!n || o.pursuer === true) return;
  const rng = mulberry32((seed ^ 0x6a09e667) >>> 0);
  const len = cells.length;
  for (let k = 0, tries = 0; k < n && tries < n * 30; tries++) {
    const at = 8 + Math.floor(rng() * Math.max(1, len - 8 - CART_CELLS - 10));
    if (at + CART_CELLS + 4 >= len - 2) continue;
    let ok = true;
    for (let i = at - 3; ok && i <= at + CART_CELLS + 3; i++) {
      const c = cells[i];
      if (!c || c.branch || c.cart || c.line || c.burstLane !== undefined) ok = false;
    }
    if (!ok || nearFork(cells, at - 3, at + CART_CELLS)) continue;
    for (let i = at; i < at + CART_CELLS; i++) cells[i].cart = true;
    k++;
  }
}

// Line drops: LINE_LEAD_CELLS marked cells, then a LINE_GAP_CELLS gap that
// only a marked jump (LINE_JUMP_UNITS) crosses, then clear ground.
function placeLines(cells, o, seed) {
  const n = count(o.lineCount, 6);
  if (!n || o.pursuer === true || o.mechanics.jump === false) return;
  const rng = mulberry32((seed ^ 0x3c6ef372) >>> 0);
  const len = cells.length;
  const total = LINE_LEAD_CELLS + LINE_GAP_CELLS;
  for (let k = 0, tries = 0; k < n && tries < n * 40; tries++) {
    const at = 10 + Math.floor(rng() * Math.max(1, len - 10 - total - 14));
    if (at + total + 8 >= len - 2) continue;
    if (!clearOf(cells, at - 4, at + total + 8) || nearFork(cells, at - 4, at + total + 8)) continue;
    for (let i = at; i < at + LINE_LEAD_CELLS; i++) cells[i].line = true;
    for (let i = at + LINE_LEAD_CELLS; i < at + total; i++) cells[i].gap = true;
    k++;
  }
}

// Fragment magnets: a pickup in one lane of a hazard-free cell.
function placeMagnets(cells, o, seed) {
  const n = count(o.magnetCount, 20);
  if (!n || o.pursuer === true) return;
  const rng = mulberry32((seed ^ 0xbb67ae85) >>> 0);
  const len = cells.length;
  for (let k = 0, tries = 0; k < n && tries < n * 20; tries++) {
    const at = 6 + Math.floor(rng() * Math.max(1, len - 6 - MAGNET_CELLS - 6));
    const lane = Math.floor(rng() * LANES);
    if (at + MAGNET_CELLS + 4 >= len - 2) continue;
    if (!clearOf(cells, at - 2, at + 2) || nearFork(cells, at - 2, at)) continue;
    cells[at].magnetLane = lane;
    k++;
  }
}

export function createState(seed, opts = {}) {
  const course = generateCourse(seed, opts);
  const s = {
    version: SCHEMA_VERSION,
    seed: course.seed,
    genOpts: sanitizeOpts(course.opts),
    tick: 0,
    distUnits: 0,
    speed: course.opts.speed,
    lane: 1,
    airTicks: 0,
    slideTicks: 0,
    stunTicks: 0,
    hearts: course.opts.hearts,
    fragments: 0,
    riskFragments: 0,
    sets: [0, 0, 0],
    setBonuses: 0,
    route: 'safe',        // route of the current branch span
    branchChoice: -1,     // index of branch currently in decision window, -1 none
    branchResolved: 0,    // branches already decided
    invalids: 0,
    terminal: null,
    pursuerGap: course.opts.pursuer === true ? PURSUER_START : null,
    burstEnd: 0,          // distUnits at which the current burst ends, 0 none
    magnetEnd: 0,         // distUnits at which the current fragment magnet ends, 0 none
    course,
  };
  return s;
}

function sanitizeOpts(o) {
  return {
    length: o.length | 0,
    speed: o.speed | 0,
    timeLimitTicks: o.timeLimitTicks | 0,
    gapRate: +o.gapRate, lowRate: +o.lowRate, relicRate: +o.relicRate,
    branchCount: o.branchCount | 0,
    riskGapRate: +o.riskGapRate, riskLowRate: +o.riskLowRate,
    hearts: o.hearts | 0,
    ...(o.pursuer === true ? { pursuer: true } : {}),
    ...((o.burstCount | 0) > 0 ? { burstCount: o.burstCount | 0 } : {}),
    ...((o.magnetCount | 0) > 0 ? { magnetCount: o.magnetCount | 0 } : {}),
    ...((o.cartCount | 0) > 0 ? { cartCount: o.cartCount | 0 } : {}),
    ...((o.lineCount | 0) > 0 ? { lineCount: o.lineCount | 0 } : {}),
    ...((o.districtCount | 0) > 0 ? { districtCount: o.districtCount | 0 } : {}),
    ...(Array.isArray(o.districtKinds) && o.districtKinds.length ? { districtKinds: o.districtKinds.filter((k) => DISTRICT_KINDS.includes(k)) } : {}),
    ...((o.slideCells | 0) > 0 ? { slideCells: Math.min(6, o.slideCells | 0) } : {}),
    ...((o.forkWindow | 0) > 0 ? { forkWindow: Math.min(10, o.forkWindow | 0) } : {}),
    mechanics: {
      turn: o.mechanics.turn !== false,
      jump: o.mechanics.jump !== false,
      slide: o.mechanics.slide !== false,
      collect: o.mechanics.collect !== false,
    },
  };
}

export function cellIndex(s) {
  return Math.floor(s.distUnits / UNITS_PER_CELL);
}

export function courseLength(s) {
  return s.course.cells.length;
}

// Index of the branch whose decision window is active, or -1.
export function activeBranch(s) {
  if (s.terminal || s.genOpts.mechanics.turn === false) return -1;
  const cells = s.course.cells;
  const ci = cellIndex(s);
  for (let i = s.branchResolved; i < cells.length; i++) {
    const span = cells[i].branch;
    if (!span) continue;
    if (ci > i) { continue; } // already passed (should not happen; resolved bumps)
    const windowStartUnits = (i - (s.genOpts.forkWindow || DEFAULT_FORK_WINDOW)) * UNITS_PER_CELL;
    if (s.distUnits >= windowStartUnits) return i;
    break; // branches are sorted; first unpassed one is the only candidate
  }
  return -1;
}

// Exact list of legal actions for this state.
export function legalActions(s) {
  if (s.terminal) return [];
  const out = [];
  const b = activeBranch(s);
  if (b >= 0) {
    // route choice at a fork: left = safe route, right = risk route
    out.push('left', 'right');
    return out;
  }
  if (s.lane > 0) out.push('left');
  if (s.lane < LANES - 1) out.push('right');
  if (s.airTicks === 0 && s.slideTicks === 0) {
    if (s.genOpts.mechanics.jump) out.push('jump');
    if (s.genOpts.mechanics.slide) out.push('slide');
  }
  return out;
}

export function invalidReason(s, action) {
  if (typeof action !== 'string' || !ACTIONS.includes(action)) return 'unknown-action';
  if (s.terminal) return 'session-over';
  const b = activeBranch(s);
  if (b >= 0) {
    if (action === 'left' || action === 'right') return null;
    return 'branch-choice-required';
  }
  if (action === 'left' && s.lane <= 0) return 'lane-edge';
  if (action === 'right' && s.lane >= LANES - 1) return 'lane-edge';
  if (action === 'jump') {
    if (!s.genOpts.mechanics.jump) return 'mechanic-disabled';
    if (s.airTicks > 0) return 'airborne';
    if (s.slideTicks > 0) return 'sliding';
    return null;
  }
  if (action === 'slide') {
    if (!s.genOpts.mechanics.slide) return 'mechanic-disabled';
    if (s.airTicks > 0) return 'airborne';
    if (s.slideTicks > 0) return 'sliding';
    return null;
  }
  return null;
}

// Validated action application. Returns { ok:true } or { ok:false, reason }.
// Invalid actions only increment the invalid counter - deterministic.
export function applyCommand(s, action) {
  const reason = invalidReason(s, action);
  if (reason) {
    s.invalids++;
    return { ok: false, reason };
  }
  const b = activeBranch(s);
  if (b >= 0) {
    // route choice: mark the fork itself as resolved so the rest of the
    // decision window plays normally and the choice survives passing the cell.
    s.route = action === 'right' ? 'risk' : 'safe';
    s.branchResolved = b + 1;
    changePursuerGap(s, EVADE_GAIN);
    return { ok: true, effect: 'route', route: s.route };
  }
  if (action === 'left') s.lane--;
  else if (action === 'right') s.lane++;
  else if (action === 'jump') {
    const marked = s.course.cells[Math.min(cellIndex(s), s.course.cells.length - 1)];
    // ticks come from the stage's own speed, so a cart stretch or burst ending mid-air never shortens the jump
    s.airTicks = Math.max(1, Math.ceil((marked && marked.line ? LINE_JUMP_UNITS : JUMP_DISTANCE_UNITS) / s.genOpts.speed));
  } else if (action === 'slide') {
    s.slideTicks = Math.max(1, Math.ceil((s.genOpts.slideCells ? s.genOpts.slideCells * UNITS_PER_CELL : SLIDE_DISTANCE_UNITS) / s.genOpts.speed));
  }
  return { ok: true, effect: action };
}

function changePursuerGap(s, amount) {
  if (s.pursuerGap !== null) s.pursuerGap = Math.max(0, Math.min(PURSUER_MAX, s.pursuerGap + amount));
}

// One fixed simulation step.
export function step(s) {
  if (s.terminal) return;
  s.tick++;
  if (s.airTicks > 0) s.airTicks--;
  if (s.slideTicks > 0) s.slideTicks--;
  if (s.stunTicks > 0) s.stunTicks--;
  changePursuerGap(s, -1);

  if (s.burstEnd > 0 && s.distUnits >= s.burstEnd) s.burstEnd = 0;
  if (s.magnetEnd > 0 && s.distUnits >= s.magnetEnd) s.magnetEnd = 0;
  {
    // the effective speed: the stage speed, doubled by a burst, then a cart stretch's 3/2
    const base = s.genOpts.speed * (s.burstEnd > 0 ? BURST_FACTOR : 1);
    const here = s.course.cells[Math.min(cellIndex(s), s.course.cells.length - 1)];
    s.speed = here && here.cart ? Math.floor((base * CART_FACTOR_NUM) / CART_FACTOR_DEN) : base;
  }

  const prevCell = cellIndex(s);
  s.distUnits += s.speed;
  const ci = cellIndex(s);
  const cells = s.course.cells;
  const last = cells.length - 1;

  // passed a fork without choosing -> default safe route
  for (let i = s.branchResolved; i <= Math.min(ci, last); i++) {
    if (cells[i] && cells[i].branch) {
      s.route = 'safe';
      s.branchResolved = i + 1;
    }
  }

  // the risk route lasts only for the branch span: once the elevated hazard
  // rates are behind the player the doubled fragment value ends with them.
  if (s.route === 'risk') {
    const b = s.branchResolved - 1;
    const span = b >= 0 && cells[b] ? cells[b].branch : 0;
    if (span && ci > b + span) s.route = 'safe';
  }

  // resolve cells newly entered this tick
  const from = Math.max(prevCell + 1, 0);
  const to = Math.min(ci, last);
  for (let i = from; i <= to; i++) {
    const c = cells[i];
    if (!c) continue;
    if (c.gap && s.airTicks === 0) {
      s.terminal = 'fell';
      return;
    }
    if (c.gap || (c.low && s.slideTicks > 0)) changePursuerGap(s, EVADE_GAIN);
    if (c.low && s.slideTicks === 0 && s.stunTicks === 0) {
      s.hearts--;
      s.stunTicks = STUN_TICKS;
      changePursuerGap(s, -HIT_LOSS);
      if (s.hearts <= 0) {
        s.terminal = 'crashed';
        return;
      }
    }
    if (c.burstLane !== undefined && c.burstLane === s.lane && s.slideTicks === 0) {
      s.burstEnd = s.distUnits + BURST_CELLS * UNITS_PER_CELL;
      s.speed = s.genOpts.speed * BURST_FACTOR;
      c.burstLane = undefined; // taken
    }
    if (c.magnetLane !== undefined && c.magnetLane === s.lane && s.slideTicks === 0) {
      s.magnetEnd = s.distUnits + MAGNET_CELLS * UNITS_PER_CELL;
      c.magnetLane = undefined; // taken
    }
    if (c.relicLane >= 0 && (c.relicLane === s.lane || s.magnetEnd > 0) && s.slideTicks === 0) {
      collectFragment(s, c.relicSet);
      c.relicLane = -1; // collected
    }
  }

  // landing on a gap (air ran out while still over it)
  const here = cells[Math.min(ci, last)];
  if (here && here.gap && s.airTicks === 0) {
    s.terminal = 'fell';
    return;
  }

  if (s.pursuerGap === 0) {
    s.terminal = 'caught';
    return;
  }

  if (ci >= last) {
    s.terminal = 'finished';
    return;
  }
  const limit = s.genOpts.timeLimitTicks;
  if (limit > 0 && s.tick >= limit) {
    s.terminal = 'time-up';
  }
}

function collectFragment(s, set) {
  if (s.route === 'risk') {
    s.fragments += 2;
    s.riskFragments += 2;
  } else {
    s.fragments += 1;
  }
  s.sets[set] = (s.sets[set] || 0) + 1;
  if (s.sets[set] === SET_SIZE) {
    s.setBonuses++;
    s.sets[set] = 0; // set completed; start collecting the next one
  }
}

// --- scoring ------------------------------------------------------------------
export function scoreBreakdown(s) {
  const distance = Math.floor(s.distUnits / UNITS_PER_CELL);
  const fragments = (s.fragments - s.riskFragments) * FRAGMENT_POINTS;
  const riskBonus = s.riskFragments * FRAGMENT_POINTS; // the x2 extra half
  const setBonus = s.setBonuses * SET_BONUS_POINTS;
  const total = distance + fragments + riskBonus + setBonus;
  return { distance, fragments, riskBonus, setBonus, total };
}

export function tieBreakMeta(s, sessionId) {
  return {
    finished: s.terminal === 'finished',
    invalids: s.invalids,
    ticks: s.tick,
    sessionId: String(sessionId == null ? '' : sessionId),
  };
}

// Compare two results per spec: completion, fewer invalids, lower ticks, id.
export function compareResults(a, b) {
  if (a.finished !== b.finished) return a.finished ? -1 : 1;
  if (a.invalids !== b.invalids) return a.invalids - b.invalids;
  if (a.ticks !== b.ticks) return a.ticks - b.ticks;
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
}

// --- serialization ------------------------------------------------------------
// Compact but complete JSON-safe snapshot. Course is regenerated from
// seed+genOpts on deserialize, then collected relics are re-applied.

export function serialize(s) {
  const collected = [];
  const burstTaken = [];
  const magnetTaken = [];
  const cells = s.course.cells;
  // cells that originally had a relic but were collected: detect by re-gen
  const fresh = generateCourse(s.seed, s.genOpts);
  for (let i = 0; i < cells.length; i++) {
    if (fresh.cells[i].relicLane >= 0 && cells[i].relicLane < 0) collected.push(i);
    if (fresh.cells[i].burstLane !== undefined && cells[i].burstLane === undefined) burstTaken.push(i);
    if (fresh.cells[i].magnetLane !== undefined && cells[i].magnetLane === undefined) magnetTaken.push(i);
  }
  return {
    version: SCHEMA_VERSION,
    seed: s.seed,
    genOpts: s.genOpts,
    tick: s.tick,
    distUnits: s.distUnits,
    speed: s.speed,
    lane: s.lane,
    airTicks: s.airTicks,
    slideTicks: s.slideTicks,
    stunTicks: s.stunTicks,
    hearts: s.hearts,
    fragments: s.fragments,
    riskFragments: s.riskFragments,
    sets: s.sets.slice(),
    setBonuses: s.setBonuses,
    route: s.route,
    branchResolved: s.branchResolved,
    invalids: s.invalids,
    terminal: s.terminal,
    ...(s.pursuerGap !== null ? { pursuerGap: s.pursuerGap } : {}),
    collected,
    ...(s.burstEnd > 0 ? { burstEnd: s.burstEnd } : {}),
    ...(burstTaken.length ? { burstTaken } : {}),
    ...(s.magnetEnd > 0 ? { magnetEnd: s.magnetEnd } : {}),
    ...(magnetTaken.length ? { magnetTaken } : {}),
  };
}

export function deserialize(d) {
  if (!d || typeof d !== 'object') throw new Error('bad snapshot');
  const version = d.version | 0;
  if (version < 1 || version > SCHEMA_VERSION) throw new Error('unsupported-version');
  const s = createState(d.seed >>> 0, migrateOpts(d.genOpts, version));
  s.tick = d.tick | 0;
  s.distUnits = d.distUnits | 0;
  s.speed = d.speed | 0;
  s.lane = Math.max(0, Math.min(LANES - 1, d.lane | 0));
  s.airTicks = d.airTicks | 0;
  s.slideTicks = d.slideTicks | 0;
  s.stunTicks = d.stunTicks | 0;
  s.hearts = d.hearts | 0;
  s.fragments = d.fragments | 0;
  s.riskFragments = d.riskFragments | 0;
  s.sets = Array.isArray(d.sets) ? d.sets.slice(0, SET_SIZE).map((x) => x | 0) : [0, 0, 0];
  while (s.sets.length < SET_SIZE) s.sets.push(0);
  s.setBonuses = d.setBonuses | 0;
  s.route = d.route === 'risk' ? 'risk' : 'safe';
  s.branchResolved = d.branchResolved | 0;
  s.invalids = d.invalids | 0;
  s.terminal = ['finished', 'crashed', 'fell', 'time-up', 'caught'].includes(d.terminal) ? d.terminal : null;
  if (s.pursuerGap !== null && Number.isInteger(d.pursuerGap)) s.pursuerGap = Math.max(0, Math.min(PURSUER_MAX, d.pursuerGap));
  if (Array.isArray(d.collected)) {
    for (const i of d.collected) {
      if (Number.isInteger(i) && i >= 0 && i < s.course.cells.length) {
        s.course.cells[i].relicLane = -1;
      }
    }
  }
  s.burstEnd = Number.isInteger(d.burstEnd) && d.burstEnd > 0 ? d.burstEnd : 0;
  s.magnetEnd = Number.isInteger(d.magnetEnd) && d.magnetEnd > 0 ? d.magnetEnd : 0;
  if (Array.isArray(d.magnetTaken)) {
    for (const i of d.magnetTaken) {
      if (Number.isInteger(i) && i >= 0 && i < s.course.cells.length) s.course.cells[i].magnetLane = undefined;
    }
  }
  if (Array.isArray(d.burstTaken)) {
    for (const i of d.burstTaken) {
      if (Number.isInteger(i) && i >= 0 && i < s.course.cells.length) s.course.cells[i].burstLane = undefined;
    }
  }
  return s;
}

// v1 -> v2: v1 had no mechanics flags / hearts.
function migrateOpts(genOpts, fromVersion) {
  const o = Object.assign(defaultGenOpts(), genOpts || {});
  if (fromVersion < 2) {
    if (o.hearts == null || o.hearts === 0) o.hearts = MAX_HEARTS;
  }
  return o;
}

// --- hashing (replay verification) --------------------------------------------
export function hashState(s) {
  let h = 0x811c9dc5;
  const mix = (v) => {
    v = (v | 0) >>> 0;
    for (let i = 0; i < 4; i++) {
      h ^= v & 0xff;
      h = Math.imul(h, 0x01000193);
      v >>>= 8;
    }
  };
  mix(s.tick);
  mix(s.distUnits);
  mix(s.speed);
  mix(s.lane);
  mix(s.airTicks);
  mix(s.slideTicks);
  mix(s.stunTicks);
  mix(s.hearts);
  mix(s.fragments);
  mix(s.riskFragments);
  mix(s.sets[0]); mix(s.sets[1]); mix(s.sets[2]);
  mix(s.setBonuses);
  mix(s.route === 'risk' ? 1 : 0);
  mix(s.branchResolved);
  mix(s.invalids);
  mix(s.terminal ? hashString(s.terminal) : 0);
  if (s.pursuerGap !== null) mix(s.pursuerGap);
  if (s.genOpts.magnetCount > 0) mix(s.magnetEnd);
  if (s.genOpts.burstCount > 0) mix(s.burstEnd); // only mixed when enabled: old hashes unchanged
  return h >>> 0;
}
