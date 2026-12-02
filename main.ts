// Nonogram solver: exact line solving (DP over placements) + propagation +
// cell probing (try both values, propagate; a contradiction fixes the cell)
// + backtracking search branching on whole-line placements (falling back to
// a single cell when a line has too many placements). Deterministic: no
// clock, no randomness; the work budget is counted in line solves, so two
// runs on the same set produce byte-identical output. Node 22, stdlib only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budget: counted in line-solve calls, shared by the
// whole set (10 instances, one 60 s wall budget). Each instance also gets
// its own cap so one hard puzzle cannot starve the rest.
let workUsed = 0;
const WORK_LIMIT = 6000000;
let workCap = WORK_LIMIT; // per-instance cap, set by the driver

interface Puzzle {
  w: number;
  h: number;
  rowClues: number[][];
  colClues: number[][];
  grid: Int8Array; // h*w, UNKNOWN/FILLED/EMPTY
}

// ---- line solver ---------------------------------------------------------
// Scratch buffers reused across calls, sized for the largest line seen.
let fwd = new Uint8Array(0);
let bwd = new Uint8Array(0);
let diffBuf = new Int32Array(0);
let emptyPref = new Int32Array(0);
let countDp = new Float64Array(0);

function ensureScratch(n: number, k: number): void {
  const need = (n + 1) * (k + 1);
  if (fwd.length < need) {
    fwd = new Uint8Array(need);
    bwd = new Uint8Array(need);
  }
  if (diffBuf.length < n + 1) diffBuf = new Int32Array(n + 1);
  if (emptyPref.length < n + 1) emptyPref = new Int32Array(n + 1);
  if (countDp.length < need) countDp = new Float64Array(need);
}

// Solve one line in place. `known` holds n cells (UNKNOWN/FILLED/EMPTY).
// Fixes every cell forced by the clue, returns the number of cells fixed,
// or -1 when the line contradicts the clue.
function solveLine(clue: number[], known: Int8Array, n: number): number {
  workUsed++;
  const k = clue.length;
  ensureScratch(n, k);
  const stride = k + 1;
  const size = (n + 1) * stride;
  // Prefix sums of EMPTY cells: block [i, i+b) holds no EMPTY cell iff
  // emptyPref[i+b] - emptyPref[i] == 0. `known` does not change during the
  // DP (cells are fixed only at the end), so this stays valid throughout.
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (known[i] === EMPTY ? 1 : 0);
  const blockOk = (i: number, b: number): boolean => emptyPref[i + b] - emptyPref[i] === 0;
  fwd.fill(0, 0, size);
  bwd.fill(0, 0, size);
  fwd[0] = 1;
  for (let i = 0; i < n; i++) {
    const base = i * stride;
    const next = (i + 1) * stride;
    for (let j = 0; j <= k; j++) {
      if (!fwd[base + j]) continue;
      // cell i empty
      if (known[i] !== FILLED) fwd[next + j] = 1;
      // place block j at [i, i + clue[j]); the gap cell after it is consumed
      if (j < k) {
        const b = clue[j];
        if (i + b <= n && blockOk(i, b)) {
          if (i + b === n) fwd[n * stride + j + 1] = 1;
          else if (known[i + b] !== FILLED) fwd[(i + b + 1) * stride + j + 1] = 1;
        }
      }
    }
  }
  if (!fwd[n * stride + k]) return -1;
  bwd[n * stride + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = k; j >= 0; j--) {
      let v = 0;
      if (known[i] !== FILLED && bwd[(i + 1) * stride + j]) v = 1;
      if (j < k) {
        const b = clue[j];
        if (i + b <= n && blockOk(i, b)) {
          if (i + b === n) {
            if (bwd[n * stride + j + 1]) v = 1;
          } else if (known[i + b] !== FILLED && bwd[(i + b + 1) * stride + j + 1]) {
            v = 1;
          }
        }
      }
      bwd[i * stride + j] = v;
    }
  }
  // canFill via the ranges of placeable blocks (difference array).
  diffBuf.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const b = clue[j];
    for (let s = 0; s + b <= n; s++) {
      if (!fwd[s * stride + j]) continue;
      if (!blockOk(s, b)) continue;
      if (s + b === n) {
        if (!bwd[n * stride + j + 1]) continue;
      } else {
        if (known[s + b] === FILLED) continue;
        if (!bwd[(s + b + 1) * stride + j + 1]) continue;
      }
      diffBuf[s]++;
      diffBuf[s + b]--;
    }
  }
  // canEmpty[c]: some j with (fwd[c][j] or B[c][j]) and bwd[c+1][j], where
  // B[c][j] means the j-th block ends exactly at c-1 (cell c being its gap):
  // the forward DP consumes the gap after each block, so fwd[c][j] alone
  // misses exactly those placements. B[c][j] holds iff j>0, the block
  // [c-b, c) (b = clue[j-1]) holds no EMPTY cell, and fwd[c-b][j-1].
  // (Using fwd[c+1][j] instead would overcount: at the line's end a block
  // ending at c is recorded at fwd[c+1][j] and does cover c.)
  let fixed = 0;
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += diffBuf[c];
    const canFill = run > 0;
    let canEmpty = false;
    if (known[c] !== FILLED) {
      for (let j = 0; j <= k; j++) {
        if (!bwd[(c + 1) * stride + j]) continue;
        if (fwd[c * stride + j]) { canEmpty = true; break; }
        if (j > 0) {
          const b = clue[j - 1];
          if (c >= b && emptyPref[c] - emptyPref[c - b] === 0 && fwd[(c - b) * stride + j - 1]) {
            canEmpty = true; break;
          }
        }
      }
    }
    if (known[c] === UNKNOWN) {
      if (canFill && !canEmpty) { known[c] = FILLED; fixed++; }
      else if (canEmpty && !canFill) { known[c] = EMPTY; fixed++; }
    }
  }
  return fixed;
}

// ---- placement counting / enumeration (for branching) --------------------
// Count placements of a line consistent with `known`, capped at cap+1.
function countPlacements(clue: number[], known: Int8Array, n: number, cap: number): number {
  const k = clue.length;
  const stride = k + 1;
  const size = (n + 1) * stride;
  ensureScratch(n, k);
  countDp.fill(0, 0, size);
  emptyPref[0] = 0;
  for (let i = 0; i < n; i++) emptyPref[i + 1] = emptyPref[i] + (known[i] === EMPTY ? 1 : 0);
  countDp[0] = 1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= k; j++) {
      const v = countDp[i * stride + j];
      if (!v) continue;
      if (known[i] !== FILLED) countDp[(i + 1) * stride + j] = Math.min(cap + 1, countDp[(i + 1) * stride + j] + v);
      if (j < k) {
        const b = clue[j];
        if (i + b <= n && emptyPref[i + b] - emptyPref[i] === 0) {
          if (i + b === n) countDp[n * stride + j + 1] = Math.min(cap + 1, countDp[n * stride + j + 1] + v);
          else if (known[i + b] !== FILLED) countDp[(i + b + 1) * stride + j + 1] = Math.min(cap + 1, countDp[(i + b + 1) * stride + j + 1] + v);
        }
      }
    }
  }
  return countDp[n * stride + k];
}

// Enumerate every placement (as a full line: FILLED for block cells, EMPTY
// elsewhere) that is consistent with `known`. Caller guarantees the count
// is small.
function enumPlacements(clue: number[], known: Int8Array, n: number, out: Int8Array[]): void {
  const k = clue.length;
  const cur = new Int8Array(n);
  cur.fill(EMPTY);
  const rec = (pos: number, j: number): void => {
    if (j === k) {
      for (let t = pos; t < n; t++) if (known[t] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const b = clue[j];
    let rest = 0;
    for (let q = j + 1; q < k; q++) rest += clue[q] + 1;
    const last = n - b - rest;
    for (let s = pos; s <= last; s++) {
      let ok = true;
      for (let t = pos; t < s; t++) if (known[t] === FILLED) { ok = false; break; }
      if (!ok) continue;
      for (let t = s; t < s + b; t++) if (known[t] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (s + b < n && known[s + b] === FILLED) continue;
      for (let t = s; t < s + b; t++) cur[t] = FILLED;
      const next = s + b < n ? s + b + 1 : n;
      rec(next, j + 1);
      for (let t = s; t < s + b; t++) cur[t] = EMPTY;
      if (known[s] === FILLED) break;
    }
  };
  rec(0, 0);
}

// ---- propagation + probing + search ---------------------------------------
function getRow(p: Puzzle, r: number, buf: Int8Array): void {
  for (let c = 0; c < p.w; c++) buf[c] = p.grid[r * p.w + c];
}
function putRow(p: Puzzle, r: number, buf: Int8Array): void {
  for (let c = 0; c < p.w; c++) p.grid[r * p.w + c] = buf[c];
}
function getCol(p: Puzzle, c: number, buf: Int8Array): void {
  for (let r = 0; r < p.h; r++) buf[r] = p.grid[r * p.w + c];
}
function putCol(p: Puzzle, c: number, buf: Int8Array): void {
  for (let r = 0; r < p.h; r++) p.grid[r * p.w + c] = buf[r];
}

// Propagate until fixpoint. `seeds` are the line ids to start dirty (null =
// all lines); callers that changed only a few cells pass just the affected
// lines, since the rest of the grid is already at a fixpoint. Returns false
// on contradiction.
let propDirty = new Uint8Array(0);
let propQueue: number[] = [];
let propBuf = new Int8Array(0);
let propBefore = new Int8Array(0);
function propagate(p: Puzzle, seeds: number[] | null): boolean {
  const total = p.h + p.w;
  if (propDirty.length < total) propDirty = new Uint8Array(total);
  const dirty = propDirty;
  dirty.fill(0, 0, total);
  propQueue.length = 0;
  const queue = propQueue;
  if (seeds === null) {
    dirty.fill(1, 0, total);
    for (let i = 0; i < total; i++) queue.push(i);
  } else {
    for (const id of seeds) {
      if (!dirty[id]) { dirty[id] = 1; queue.push(id); }
    }
  }
  const maxN = Math.max(p.w, p.h);
  if (propBuf.length < maxN) {
    propBuf = new Int8Array(maxN);
    propBefore = new Int8Array(maxN);
  }
  const buf = propBuf;
  const before = propBefore;
  while (queue.length > 0) {
    if (workUsed > workCap) return false;
    const id = queue.pop()!;
    dirty[id] = 0;
    const isRow = id < p.h;
    const clue = isRow ? p.rowClues[id] : p.colClues[id - p.h];
    const n = isRow ? p.w : p.h;
    if (isRow) getRow(p, id, buf); else getCol(p, id - p.h, buf);
    before.set(buf.subarray(0, n));
    const r = solveLine(clue, buf.subarray(0, n), n);
    if (r < 0) return false;
    if (r > 0) {
      if (isRow) putRow(p, id, buf); else putCol(p, id - p.h, buf);
      for (let c = 0; c < n; c++) {
        if (buf[c] !== before[c]) {
          const other = isRow ? p.h + c : c;
          if (!dirty[other]) { dirty[other] = 1; queue.push(other); }
        }
      }
    }
  }
  return true;
}

function isComplete(p: Puzzle): boolean {
  for (let i = 0; i < p.grid.length; i++) if (p.grid[i] === UNKNOWN) return false;
  return true;
}

let nodes = 0;
const NODE_LIMIT = 200000;

// One probing round: for every unknown cell (row-major), try FILLED and
// EMPTY on a scratch copy and propagate; a contradiction fixes the cell to
// the other value. Returns the number of cells fixed, or -1 when the puzzle
// itself is contradictory. Bounded by the work budget.
function probeRound(p: Puzzle): number {
  const scratch = new PuzzleView(p);
  let fixed = 0;
  let probed = 0;
  for (let r = 0; r < p.h; r++) {
    for (let c = 0; c < p.w; c++) {
      if (p.grid[r * p.w + c] !== UNKNOWN) continue;
      if ((probed++ & 63) === 0 && workUsed > workCap) return fixed;
      const fillBad = !scratch.tryCell(p, r, c, FILLED);
      const emptyBad = !scratch.tryCell(p, r, c, EMPTY);
      if (fillBad && emptyBad) return -1;
      if (fillBad) {
        p.grid[r * p.w + c] = EMPTY;
        fixed++;
        if (!propagate(p, [r, p.h + c])) return -1;
      } else if (emptyBad) {
        p.grid[r * p.w + c] = FILLED;
        fixed++;
        if (!propagate(p, [r, p.h + c])) return -1;
      }
    }
  }
  return fixed;
}

// Helper holding a scratch grid for probing trials.
class PuzzleView {
  grid: Int8Array;
  constructor(p: Puzzle) {
    this.grid = new Int8Array(p.grid.length);
  }
  // Try setting cell (r,c) to v on a copy of p's grid; propagate the two
  // affected lines and their cascade. True when no contradiction follows.
  tryCell(p: Puzzle, r: number, c: number, v: number): boolean {
    this.grid.set(p.grid);
    this.grid[r * p.w + c] = v;
    const q: Puzzle = { w: p.w, h: p.h, rowClues: p.rowClues, colClues: p.colClues, grid: this.grid };
    return propagate(q, [r, p.h + c]);
  }
}

function search(p: Puzzle, seeds: number[] | null): boolean {
  nodes++;
  if (nodes > NODE_LIMIT || workUsed > workCap) return false;
  if (!propagate(p, seeds)) return false;
  if (isComplete(p)) return true;
  // Probe until a round fixes nothing, then branch.
  for (;;) {
    if (nodes > NODE_LIMIT || workUsed > workCap) return false;
    const fixed = probeRound(p);
    if (fixed < 0) return false;
    if (fixed === 0) break;
    if (isComplete(p)) return true;
  }
  // Pick the undecided line with the fewest placements. Shortlist by
  // unknown-cell count first so placement counting stays cheap.
  const buf = new Int8Array(Math.max(p.w, p.h));
  const cand: { id: number; isRow: boolean; n: number; unk: number }[] = [];
  for (let r = 0; r < p.h; r++) {
    getRow(p, r, buf);
    let unk = 0;
    for (let c = 0; c < p.w; c++) if (buf[c] === UNKNOWN) unk++;
    if (unk > 0) cand.push({ id: r, isRow: true, n: p.w, unk });
  }
  for (let c = 0; c < p.w; c++) {
    getCol(p, c, buf);
    let unk = 0;
    for (let r = 0; r < p.h; r++) if (buf[r] === UNKNOWN) unk++;
    if (unk > 0) cand.push({ id: c, isRow: false, n: p.h, unk });
  }
  if (cand.length === 0) return false;
  cand.sort((a, b) => a.unk - b.unk || (a.isRow ? 0 : 1) - (b.isRow ? 0 : 1) || a.id - b.id);
  let best = cand[0]!;
  let bestCount = Infinity;
  const shortlist = cand.slice(0, 6);
  for (const ln of shortlist) {
    if (ln.isRow) getRow(p, ln.id, buf); else getCol(p, ln.id, buf);
    const cnt = countPlacements(ln.isRow ? p.rowClues[ln.id] : p.colClues[ln.id], buf.subarray(0, ln.n), ln.n, 32);
    if (cnt < bestCount) { bestCount = cnt; best = ln; }
    if (cnt <= 2) break;
  }
  const saved = p.grid.slice();
  if (bestCount <= 32) {
    const line = new Int8Array(best.n);
    if (best.isRow) getRow(p, best.id, line); else getCol(p, best.id, line);
    const placements: Int8Array[] = [];
    enumPlacements(best.isRow ? p.rowClues[best.id] : p.colClues[best.id], line, best.n, placements);
    const seeds: number[] = [];
    if (best.isRow) { for (let c = 0; c < p.w; c++) seeds.push(p.h + c); }
    else { for (let r = 0; r < p.h; r++) seeds.push(r); }
    for (const pl of placements) {
      p.grid.set(saved);
      if (best.isRow) putRow(p, best.id, pl); else putCol(p, best.id, pl);
      if (search(p, seeds)) return true;
      if (nodes > NODE_LIMIT || workUsed > workCap) { p.grid.set(saved); return false; }
    }
    p.grid.set(saved);
    return false;
  }
  // Too many placements: branch on one unknown cell of that line.
  const line = new Int8Array(best.n);
  if (best.isRow) getRow(p, best.id, line); else getCol(p, best.id, line);
  let cell = -1;
  for (let i = 0; i < best.n; i++) if (line[i] === UNKNOWN) { cell = i; break; }
  if (cell < 0) { p.grid.set(saved); return false; }
  for (const v of [FILLED, EMPTY]) {
    p.grid.set(saved);
    if (best.isRow) p.grid[best.id * p.w + cell] = v;
    else p.grid[cell * p.w + best.id] = v;
    if (search(p, best.isRow ? [best.id, p.h + cell] : [cell, p.h + best.id])) return true;
    if (nodes > NODE_LIMIT || workUsed > workCap) { p.grid.set(saved); return false; }
  }
  p.grid.set(saved);
  return false;
}

// ---- driver ----------------------------------------------------------------
function parsePuzzle(text: string): Puzzle {
  const lines = text.split('\n').map((s) => s.trim()).filter((s) => s.length > 0);
  const [w, h] = lines[0]!.split(/\s+/).map(Number);
  const rowClues: number[][] = [];
  const colClues: number[][] = [];
  for (let r = 0; r < h; r++) {
    const parts = lines[1 + r]!.split(/\s+/).map(Number);
    rowClues.push(parts.length === 1 && parts[0] === 0 ? [] : parts);
  }
  for (let c = 0; c < w; c++) {
    const parts = lines[1 + h + c]!.split(/\s+/).map(Number);
    colClues.push(parts.length === 1 && parts[0] === 0 ? [] : parts);
  }
  return { w: w!, h: h!, rowClues, colClues, grid: new Int8Array(w! * h!) };
}

function main(): void {
  const ids = readdirSync(INPUT).sort();
  const puzzles: Puzzle[] = [];
  for (const id of ids) {
    const p = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    puzzles.push(p);
  }
  for (let i = 0; i < ids.length; i++) {
    const p = puzzles[i]!;
    // Per-instance work cap, by size: mid-size puzzles (the 40-50s) are the
    // dearest solvable ones (practice i005 needs ~82k), so they get room;
    // the 60-70s burn any budget without converging, so they fail fast and
    // cannot starve the set. The caps keep the whole set well inside the
    // 60 s wall budget.
    const maxSide = Math.max(p.w, p.h);
    workCap = workUsed + (maxSide >= 60 ? 80000 : 150000);
    nodes = 0;
    search(p, null);
    const out: string[] = [];
    for (let r = 0; r < p.h; r++) {
      let s = '';
      for (let c = 0; c < p.w; c++) s += p.grid[r * p.w + c] === FILLED ? '#' : '.';
      out.push(s);
    }
    mkdirSync(join(OUTPUT, ids[i]!), { recursive: true });
    writeFileSync(join(OUTPUT, ids[i]!, 'solution.txt'), out.join('\n') + '\n');
  }
}

main();
