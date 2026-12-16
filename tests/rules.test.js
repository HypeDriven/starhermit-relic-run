// Rules engine tests: actions, invalid reasons, scoring, terminals,
// serialization, fuzz safety.
import { describe, it, expect } from './expect.mjs';
import * as R from '../src/rules.js';

function runSteps(s, n) { for (let i = 0; i < n && !s.terminal; i++) R.step(s); }

it('the pursuer catches a runner who hits the opening barrier and can be evaded by sliding', () => {
  const options = { pursuer: true, branchCount: 0, speed: 12 };
  const caught = R.createState(1, options);
  runSteps(caught, 24);
  expect(caught.terminal).toBe('caught');
  expect(caught.hearts).toBe(2);
  expect(caught.pursuerGap).toBe(0);

  const dodged = R.createState(1, options);
  runSteps(dodged, 20);
  expect(R.applyCommand(dodged, 'slide').ok).toBe(true);
  runSteps(dodged, 4);
  expect(dodged.hearts).toBe(3);
  expect(dodged.pursuerGap).toBe(78);
  const restored = R.deserialize(R.serialize(dodged));
  expect(restored.pursuerGap).toBe(dodged.pursuerGap);
  expect(R.hashState(restored)).toBe(R.hashState(dodged));
});

describe('burst lane', () => {
  const quiet = { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, length: 120, speed: 12 };

  it('is off by default and leaves existing courses untouched', () => {
    const plain = R.createState(31, {});
    expect(plain.course.cells.some((c) => c.burstLane !== undefined)).toBe(false);
    const withBurst = R.createState(31, { burstCount: 3 });
    const strip = (c) => ({ ...c, burstLane: undefined });
    expect(withBurst.course.cells.map(strip)).toEqual(plain.course.cells.map(strip));
  });

  it('raises speed for BURST_CELLS cells, then drops back', () => {
    const s = R.createState(32, { ...quiet, burstCount: 1 });
    const at = s.course.cells.findIndex((c) => c.burstLane !== undefined);
    expect(at).toBeGreaterThan(0);
    s.lane = s.course.cells[at].burstLane;
    let guard = 0;
    while (s.burstEnd === 0 && !s.terminal && guard++ < 5000) R.step(s);
    expect(s.speed).toBe(12 * R.BURST_FACTOR);
    const start = s.distUnits;
    guard = 0;
    while (s.burstEnd > 0 && guard++ < 5000) R.step(s);
    expect(s.speed).toBe(12);
    expect(s.distUnits - start).toBeGreaterThanOrEqual(R.BURST_CELLS * R.UNITS_PER_CELL);
    expect(s.course.cells[at].burstLane).toBe(undefined);
  });

  it('is missed from another lane or while sliding', () => {
    const s = R.createState(32, { ...quiet, burstCount: 1 });
    const at = s.course.cells.findIndex((c) => c.burstLane !== undefined);
    s.lane = (s.course.cells[at].burstLane + 1) % 3;
    runSteps(s, 30 * 20);
    expect(s.burstEnd).toBe(0);
    expect(s.speed).toBe(12);
  });

  it('never places a burst near a hazard or fork, and survives a snapshot mid-burst', () => {
    const s = R.createState(33, { burstCount: 6, length: 400 });
    s.course.cells.forEach((c, i) => {
      if (c.burstLane === undefined) return;
      for (let k = i - 2; k <= i + R.BURST_CELLS + 8; k++) {
        expect(!!(s.course.cells[k].gap || s.course.cells[k].low || s.course.cells[k].branch)).toBe(false);
      }
    });
    const t = R.createState(32, { ...quiet, burstCount: 1 });
    t.lane = t.course.cells.find((c) => c.burstLane !== undefined).burstLane;
    let guard = 0;
    while (t.burstEnd === 0 && guard++ < 5000) R.step(t);
    R.step(t);
    const u = R.deserialize(R.serialize(t));
    expect(u.burstEnd).toBe(t.burstEnd);
    expect(R.hashState(u)).toBe(R.hashState(t));
    runSteps(t, 40); runSteps(u, 40);
    expect(R.hashState(u)).toBe(R.hashState(t));
    expect(R.serialize(u).burstTaken).toEqual(R.serialize(t).burstTaken);
  });
});

describe('legal actions', () => {
  it('offers lane moves and jump/slide on open ground', () => {
    const s = R.createState(1, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    const legal = R.legalActions(s);
    expect(legal).toContain('left');
    expect(legal).toContain('right');
    expect(legal).toContain('jump');
    expect(legal).toContain('slide');
  });

  it('applies each legal action', () => {
    const s = R.createState(2, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    expect(R.applyCommand(s, 'left').ok).toBe(true);
    expect(s.lane).toBe(0);
    expect(R.applyCommand(s, 'right').ok).toBe(true);
    expect(s.lane).toBe(1);
    expect(R.applyCommand(s, 'jump').ok).toBe(true);
    expect(s.airTicks).toBeGreaterThan(0);
    runSteps(s, 30);
    expect(R.applyCommand(s, 'slide').ok).toBe(true);
    expect(s.slideTicks).toBeGreaterThan(0);
  });

  it('offers route choice at a branch window', () => {
    const s = R.createState(3, { gapRate: 0, lowRate: 0, branchCount: 1, relicRate: 0 });
    // run until the branch window opens
    let guard = 0;
    while (R.activeBranch(s) < 0 && guard++ < 5000) R.step(s);
    expect(R.activeBranch(s)).toBeGreaterThanOrEqual(0);
    expect(R.legalActions(s)).toEqual(['left', 'right']);
    const r = R.applyCommand(s, 'right');
    expect(r.ok).toBe(true);
    expect(s.route).toBe('risk');
  });

  it('keeps the risk route after passing the fork and frees other actions', () => {
    const s = R.createState(3, { gapRate: 0, lowRate: 0, branchCount: 1, relicRate: 0 });
    const forkCell = s.course.cells.findIndex((c) => c.branch);
    expect(forkCell).toBeGreaterThan(0);
    let guard = 0;
    while (R.activeBranch(s) < 0 && guard++ < 5000) R.step(s);
    R.applyCommand(s, 'right');
    // the fork is settled: normal moves are legal again inside the window
    expect(R.activeBranch(s)).toBe(-1);
    expect(R.legalActions(s)).toContain('jump');
    // and the choice survives crossing the fork cell
    guard = 0;
    while (R.cellIndex(s) <= forkCell && !s.terminal && guard++ < 5000) R.step(s);
    expect(s.route).toBe('risk');
  });

  it('ends the risk route once the branch span is behind the player', () => {
    const s = R.createState(3, {
      gapRate: 0, lowRate: 0, riskGapRate: 0, riskLowRate: 0,
      branchCount: 1, relicRate: 0, length: 400,
    });
    const forkCell = s.course.cells.findIndex((c) => c.branch);
    const span = s.course.cells[forkCell].branch;
    let guard = 0;
    while (R.activeBranch(s) < 0 && guard++ < 5000) R.step(s);
    R.applyCommand(s, 'right');
    expect(forkCell + span + 2).toBeLessThan(s.course.cells.length);
    guard = 0;
    while (R.cellIndex(s) < forkCell + span && !s.terminal && guard++ < 5000) R.step(s);
    expect(s.route).toBe('risk'); // still doubled on the last cell of the span
    guard = 0;
    while (R.cellIndex(s) <= forkCell + span && !s.terminal && guard++ < 5000) R.step(s);
    expect(s.route).toBe('safe');
  });

  it('returns no actions when terminal', () => {
    const s = R.createState(4, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    s.terminal = 'finished';
    expect(R.legalActions(s)).toEqual([]);
    expect(R.applyCommand(s, 'jump').reason).toBe('session-over');
  });
});

describe('invalid action reasons', () => {
  it('lane-edge', () => {
    const s = R.createState(5, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    R.applyCommand(s, 'left');
    const r = R.applyCommand(s, 'left');
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('lane-edge');
    expect(s.invalids).toBe(1);
  });
  it('airborne blocks jump and slide', () => {
    const s = R.createState(6, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    R.applyCommand(s, 'jump');
    expect(R.applyCommand(s, 'jump').reason).toBe('airborne');
    expect(R.applyCommand(s, 'slide').reason).toBe('airborne');
  });
  it('sliding blocks jump', () => {
    const s = R.createState(7, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    R.applyCommand(s, 'slide');
    expect(R.applyCommand(s, 'jump').reason).toBe('sliding');
  });
  it('branch-choice-required', () => {
    const s = R.createState(8, { gapRate: 0, lowRate: 0, branchCount: 1, relicRate: 0 });
    let guard = 0;
    while (R.activeBranch(s) < 0 && guard++ < 5000) R.step(s);
    expect(R.applyCommand(s, 'jump').reason).toBe('branch-choice-required');
  });
  it('unknown-action and mechanic-disabled', () => {
    const s = R.createState(9, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    expect(R.applyCommand(s, 'fly').reason).toBe('unknown-action');
    expect(R.applyCommand(s, 42).reason).toBe('unknown-action');
    const s2 = R.createState(9, { mechanics: { turn: true, jump: false, slide: true, collect: true } });
    expect(R.applyCommand(s2, 'jump').reason).toBe('mechanic-disabled');
  });
});

describe('scoring components', () => {
  it('distance score grows with progress', () => {
    const s = R.createState(10, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    runSteps(s, 24); // ~1 cell at speed 12 (2 ticks/cell)
    const bd = R.scoreBreakdown(s);
    expect(bd.distance).toBeGreaterThan(0);
    expect(bd.total).toBe(bd.distance + bd.fragments + bd.riskBonus + bd.setBonus);
  });

  it('fragment collection, set bonus, risk multiplier', () => {
    const s = R.createState(11, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, length: 60 });
    // hand-place relics: 3 of set 0 in center lane + 1 of set 1
    const cells = s.course.cells;
    cells[10].relicLane = 1; cells[10].relicSet = 0;
    cells[12].relicLane = 1; cells[12].relicSet = 0;
    cells[14].relicLane = 1; cells[14].relicSet = 0;
    cells[16].relicLane = 1; cells[16].relicSet = 1;
    runSteps(s, 30 * 4);
    const bd = R.scoreBreakdown(s);
    expect(s.fragments).toBe(4);
    expect(s.setBonuses).toBe(1);
    expect(bd.fragments).toBe(4 * R.FRAGMENT_POINTS);
    expect(bd.setBonus).toBe(R.SET_BONUS_POINTS);
    expect(bd.riskBonus).toBe(0);

    // risk route doubles fragment value
    const s2 = R.createState(11, { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, length: 60 });
    s2.course.cells[10].relicLane = 1; s2.course.cells[10].relicSet = 1;
    s2.route = 'risk';
    runSteps(s2, 30 * 4);
    expect(s2.fragments).toBe(2);
    expect(s2.riskFragments).toBe(2);
    const bd2 = R.scoreBreakdown(s2);
    expect(bd2.riskBonus).toBe(2 * R.FRAGMENT_POINTS);
    expect(bd2.fragments).toBe(0);
  });
});

describe('terminal states', () => {
  it('finished', () => {
    const s = R.createState(12, { length: 30, gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    runSteps(s, 30 * 30);
    expect(s.terminal).toBe('finished');
  });
  it('fell when running into a gap grounded', () => {
    const s = R.createState(13, { length: 60, gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0 });
    s.course.cells[6].gap = true;
    runSteps(s, 30 * 10);
    expect(s.terminal).toBe('fell');
  });
  it('crashed after losing all hearts to barriers', () => {
    const s = R.createState(14, { length: 200, gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, hearts: 1 });
    s.course.cells[6].low = true;
    runSteps(s, 30 * 10);
    expect(s.terminal).toBe('crashed');
  });
  it('time-up when the clock runs out', () => {
    const s = R.createState(15, { length: 2000, gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, timeLimitTicks: 30 });
    runSteps(s, 60);
    expect(s.terminal).toBe('time-up');
  });
  it('jumping clears a gap', () => {
    const s = R.createState(16, { length: 60, gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, speed: 12 });
    s.course.cells[6].gap = true;
    // jump when 2 cells away
    let guard = 0;
    while (!s.terminal && guard++ < 2000) {
      const ci = Math.floor(s.distUnits / R.UNITS_PER_CELL);
      if (ci === 4 && s.airTicks === 0) R.applyCommand(s, 'jump');
      R.step(s);
    }
    expect(s.terminal).toBe('finished');
  });
});

describe('serialization', () => {
  it('round-trips exactly', () => {
    const s = R.createState(17, {});
    runSteps(s, 100);
    R.applyCommand(s, 'jump');
    runSteps(s, 5);
    const d = R.serialize(s);
    const s2 = R.deserialize(d);
    expect(R.hashState(s2)).toBe(R.hashState(s));
    expect(R.serialize(s2)).toEqual(d);
  });
  it('round-trips with collected relics', () => {
    const s = R.createState(18, { relicRate: 0.8, gapRate: 0, lowRate: 0, branchCount: 0 });
    runSteps(s, 60);
    const d = R.serialize(s);
    const s2 = R.deserialize(d);
    expect(R.hashState(s2)).toBe(R.hashState(s));
  });
  it('migrates v1 snapshots (no hearts field)', () => {
    const s = R.createState(19, {});
    const d = R.serialize(s);
    d.version = 1;
    delete d.genOpts.hearts;
    const s2 = R.deserialize(d);
    expect(s2.genOpts.hearts).toBe(R.MAX_HEARTS);
  });
  it('rejects garbage snapshots', () => {
    expect(() => R.deserialize(null)).toThrow();
    expect(() => R.deserialize({ version: 99 })).toThrow();
    expect(() => R.deserialize('')).toThrow();
  });
});

describe('fuzz safety', () => {
  it('malformed commands never hang or corrupt state', () => {
    const s = R.createState(20, {});
    const junk = [null, undefined, '', 'x'.repeat(1000), {}, [], NaN, -1, 1e9, 'jump\0', 'LEFT'];
    for (const j of junk) {
      const r = R.applyCommand(s, j);
      expect(r.ok).toBe(false);
      R.step(s);
      expect(Number.isFinite(s.distUnits)).toBe(true);
      expect(s.tick).toBeLessThan(100000);
    }
  });
  it('random action streams terminate with no NaN', () => {
    const rng = R.mulberry32(42);
    for (let trial = 0; trial < 20; trial++) {
      const s = R.createState(100 + trial, {});
      let guard = 0;
      while (!s.terminal && guard++ < 30000) {
        const legal = R.legalActions(s);
        if (legal.length && rng() < 0.3) {
          R.applyCommand(s, legal[Math.floor(rng() * legal.length)]);
        }
        R.step(s);
        expect(Number.isFinite(s.distUnits)).toBe(true);
      }
      expect(s.terminal).not.toBeNull();
      expect(guard).toBeLessThan(30000);
    }
  });
});

describe('determinism', () => {
  it('same seed same course', () => {
    const a = R.createState(77, {});
    const b = R.createState(77, {});
    expect(R.hashState(a)).toBe(R.hashState(b));
    expect(a.course.cells).toEqual(b.course.cells);
  });
  it('hashState has no boolean-mixing bugs', () => {
    const s = R.createState(78, {});
    const h1 = R.hashState(s);
    s.lane = 0;
    const h2 = R.hashState(s);
    expect(h1).not.toBe(h2);
  });
});

describe('set pieces', () => {
  const quiet = { gapRate: 0, lowRate: 0, branchCount: 0, relicRate: 0, length: 140, speed: 12 };
  const strip = (c) => ({ gap: c.gap, low: c.low, relicLane: c.relicLane, relicSet: c.relicSet, branch: c.branch, burstLane: undefined });

  it('are off by default and leave existing courses untouched', () => {
    const plain = R.createState(41, {});
    const fancy = R.createState(41, { magnetCount: 3, cartCount: 2, lineCount: 1 });
    expect(plain.course.cells.some((c) => c.cart || c.line || c.district || c.magnetLane !== undefined)).toBe(false);
    // hazards and fragments are the same apart from what a line drop adds
    const gaps = (s) => s.course.cells.filter((c) => c.low).length;
    expect(gaps(fancy)).toBe(gaps(plain));
    expect(R.generateCourse(41, {}).cells).toEqual(plain.course.cells);
  });

  it('cart stretch: 3/2 speed on the marked cells only, the same moves', () => {
    const s = R.createState(42, { ...quiet, cartCount: 1 });
    const first = s.course.cells.findIndex((c) => c.cart);
    expect(first).toBeGreaterThan(0);
    expect(s.course.cells.filter((c) => c.cart).length).toBe(R.CART_CELLS);
    const speeds = { before: new Set(), inside: new Set(), after: new Set() };
    while (!s.terminal && R.cellIndex(s) < first + R.CART_CELLS + 4) {
      R.step(s);
      const ci = R.cellIndex(s);
      if (ci < first) speeds.before.add(s.speed);
      else if (ci > first && ci < first + R.CART_CELLS) speeds.inside.add(s.speed);
      else if (ci > first + R.CART_CELLS) speeds.after.add(s.speed);
    }
    expect([...speeds.before].join()).toBe('12');
    expect([...speeds.inside].join()).toBe('18');
    expect([...speeds.after].join()).toBe('12');
    expect(R.applyCommand(R.createState(42, { ...quiet, cartCount: 1 }), 'jump').ok).toBe(true);
  });

  it('line drop: a marked jump crosses the long gap, a plain jump and no jump fall', () => {
    const make = () => R.createState(43, { ...quiet, lineCount: 1 });
    const probe = make();
    const first = probe.course.cells.findIndex((c) => c.line);
    expect(first).toBeGreaterThan(0);
    const gaps = probe.course.cells.filter((c) => c.gap).length;
    expect(gaps).toBe(R.LINE_GAP_CELLS);
    const run = (jumpCell) => {
      const s = make();
      while (!s.terminal && s.course.cells.length - 1 > R.cellIndex(s)) {
        if (R.cellIndex(s) === jumpCell && s.airTicks === 0) R.applyCommand(s, 'jump');
        R.step(s);
      }
      return s.terminal;
    };
    expect(run(first)).toBe('finished');
    expect(run(first + R.LINE_LEAD_CELLS - 1)).toBe('finished');
    expect(run(first - 1)).toBe('fell'); // an unmarked jump covers only 3 cells... then the gap
    expect(run(-1)).toBe('fell');
  });

  it('fragment magnet: pulls fragments from every lane for MAGNET_CELLS, then stops', () => {
    const s = R.createState(44, { ...quiet, relicRate: 0.9, magnetCount: 1 });
    const at = s.course.cells.findIndex((c) => c.magnetLane !== undefined);
    expect(at).toBeGreaterThan(0);
    s.lane = s.course.cells[at].magnetLane;
    let guard = 0;
    while (s.magnetEnd === 0 && !s.terminal && guard++ < 5000) R.step(s);
    expect(s.magnetEnd).toBeGreaterThan(0);
    // a fragment in another lane inside the magnet's reach is collected
    const target = s.course.cells.findIndex((c, i) => i > R.cellIndex(s) + 1 && c.relicLane >= 0 && c.relicLane !== s.lane);
    expect(target).toBeGreaterThan(0);
    const before = s.fragments;
    while (R.cellIndex(s) <= target && !s.terminal) R.step(s);
    if (target * R.UNITS_PER_CELL < s.magnetEnd + R.UNITS_PER_CELL) expect(s.fragments).toBeGreaterThan(before);
    guard = 0;
    while (s.magnetEnd > 0 && guard++ < 5000) R.step(s);
    expect(s.magnetEnd).toBe(0);
    const restored = R.deserialize(R.serialize(s));
    expect(R.hashState(restored)).toBe(R.hashState(s));
    expect(restored.course.cells[at].magnetLane).toBe(undefined);
  });

  it('districts: snow turns gaps into barriers, cliff turns barriers into gaps, hot adds hazards', () => {
    const base = { length: 400, speed: 12, gapRate: 0.05, lowRate: 0.07, relicRate: 0.3, branchCount: 0 };
    const count = (cells, f) => cells.filter(f).length;
    const plain = R.generateCourse(45, base).cells;
    for (const kind of ['snow', 'cliff', 'hot']) {
      const cells = R.generateCourse(45, { ...base, districtCount: 4, districtKinds: [kind] }).cells;
      expect(count(cells, (c) => c.district === kind)).toBeGreaterThan(40);
      const inside = (f) => count(cells, (c) => c.district && f(c));
      if (kind === 'snow') expect(inside((c) => c.gap)).toBe(0);
      if (kind === 'cliff') expect(inside((c) => c.low)).toBe(0);
      if (kind === 'hot') expect(count(cells, (c) => c.gap || c.low)).toBeGreaterThan(count(plain, (c) => c.gap || c.low));
    }
  });

  it('runner knacks: a longer slide and an earlier fork window', () => {
    const slide = R.createState(46, { ...quiet, slideCells: 5 });
    R.applyCommand(slide, 'slide');
    expect(slide.slideTicks).toBe(Math.ceil((5 * R.UNITS_PER_CELL) / 12));
    const plain = R.createState(46, { ...quiet });
    R.applyCommand(plain, 'slide');
    expect(plain.slideTicks).toBe(Math.ceil((3 * R.UNITS_PER_CELL) / 12));
    const fork = (extra) => {
      const s = R.createState(47, { ...quiet, branchCount: 1, ...extra });
      const at = s.course.cells.findIndex((c) => c.branch);
      let tick = 0;
      while (R.activeBranch(s) < 0 && tick++ < 5000) R.step(s);
      return at - R.cellIndex(s);
    };
    expect(fork({})).toBe(R.DEFAULT_FORK_WINDOW);
    expect(fork({ forkWindow: 9 })).toBe(9);
  });

  it('every shipped stage, practice level, daily and season can still be finished by the policy', () => {
    // covered by validateContent in content.test.js; here: determinism of the new pieces
    const opts = { cartCount: 2, lineCount: 1, magnetCount: 2, burstCount: 2, districtCount: 3, length: 220 };
    const a = R.generateCourse(48, opts), b = R.generateCourse(48, opts);
    expect(a.cells).toEqual(b.cells);
    const s = R.createState(48, opts);
    expect(R.hashState(R.deserialize(R.serialize(s)))).toBe(R.hashState(s));
  });
});
