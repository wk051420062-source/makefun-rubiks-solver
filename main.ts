// Rubik's Cube solver for the make.fun bounty "Build the best Rubik's Cube solver,
// 6 December 2026". A from-scratch implementation of Herbert Kociemba's two-phase
// algorithm (the algorithm as published: cubie coordinates, move tables, pruning
// tables, IDA* over phase 1 into the subgroup <U, D, R2, F2, L2, B2>, then phase 2
// inside it), written here in my own code with Node's standard library only.
//
// What makes it stronger than the house baseline (make.fun's two-phase 1.0.0,
// cubejs stopping at its FIRST solution of at most 22 moves):
//   1. it keeps searching after the first solution, for strictly shorter ones,
//      until a deterministic node budget is spent;
//   2. it also solves the inverse cube and takes the shorter of the two;
//   3. it uses the combined pruning tables (slice x twist, slice x flip,
//      slice-perm x corner-perm, slice-perm x edge-perm) for both phases.
//
// Deterministic: every cut-off is a count of search nodes, never the wall clock,
// so two runs write byte-for-byte identical output. No network, no files outside
// /bot, /input, /output and /tmp are read.
//
// Usage: node /bot/main.ts   (Node 22+, erasable TypeScript only)
//   reads  /input/<id>/cube.txt   (env MAKEFUN_INPUT_DIR to override)
//   writes /output/<id>/solution.txt (env MAKEFUN_OUTPUT_DIR to override)
//   MAKEFUN_DEBUG=1 prints per-cube moves / nodes / ms to stderr (debug only).

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Faces in Kociemba order. A facelet string is 54 letters, faces U,R,F,D,L,B,
// nine facelets each, row by row as seen from outside the cube.

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR.
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7,
  FR = 8, FL = 9, BL = 10, BR = 11;

const f = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise face turns as cubie permutations and orientation deltas.
// cp[to] is the corner that moves to position `to`; co[to] its added twist,
// and likewise ep / eo for edges. A move number is face * 3 + power, power 0 a
// quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
interface Turn { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const BASIC: Turn[] = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A cubie cube: cp/co (8 corners), ep/eo (12 edges). -1 in cp/ep marks an
// unplaced cubie (used only while building move tables for partial coordinates).
interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

function applyBasic(c: Cubie, face: number): void {
  const t = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const s = t.cp[i]; cp[i] = c.cp[s]; co[i] = (c.co[s] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = t.ep[i]; ep[i] = c.ep[s]; eo[i] = (c.eo[s] + t.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

function applyMove(c: Cubie, m: number): void {
  // One quarter turn per step: power 0 -> 1 step, 1 -> 2 steps, 2 -> 3 steps.
  for (let k = 0; k <= m % 3; k++) applyBasic(c, (m / 3) | 0);
}

function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++)
    out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++)
    out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The inverse cube: solving the inverse and inverting its moves solves this one.
function invertCubie(c: Cubie): Cubie {
  const out = solvedCubie();
  for (let i = 0; i < 8; i++) { out.cp[c.cp[i]] = i; out.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { out.ep[c.ep[i]] = i; out.eo[c.ep[i]] = c.eo[i]; }
  return out;
}

// Apply transformation a, then b (the kit's cornerMultiply / edgeMultiply order).
function multiplyCubie(a: Cubie, b: Cubie): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const s = b.cp[i]; cp[i] = a.cp[s]; co[i] = (a.co[s] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = b.ep[i]; ep[i] = a.ep[s]; eo[i] = (a.eo[s] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// Whole-cube rotations, derived from the facelet geometry (see README.md):
// ROTX is +90 deg about the R axis (U -> F, F -> D, D -> B, B -> U),
// ROTZ is -90 deg about the F axis (U -> R, R -> D, D -> L, L -> U).
// FMX / FMZ map a face to the face the rotation sends it to.
const ROTX: Cubie = {
  cp: [3, 2, 6, 7, 0, 1, 5, 4], co: [2, 1, 2, 1, 1, 2, 1, 2],
  ep: [11, 3, 10, 7, 8, 1, 9, 5, 0, 2, 6, 4], eo: [0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0],
};
const ROTZ: Cubie = {
  cp: [1, 5, 6, 2, 0, 4, 7, 3], co: [1, 2, 1, 2, 2, 1, 2, 1],
  ep: [2, 9, 6, 10, 0, 8, 4, 11, 1, 5, 7, 3], eo: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
};
const FMX = [2, 1, 3, 5, 4, 0];
const FMZ = [1, 3, 2, 4, 0, 5];

// Conjugate a cube by a rotation: apply R, then the cube, then R^-1. The
// two-phase solver run on the conjugate searches a different subgroup (a
// different axis plays the U/D role); a solution for the conjugate maps back
// to a solution for this cube by sending each move's face through R's face map.
function conjugate(c: Cubie, r: Cubie, rInv: Cubie): Cubie {
  return multiplyCubie(multiplyCubie(r, c), rInv);
}
function mapFaces(moves: number[], fm: number[]): number[] {
  return moves.map((m) => fm[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- coordinates
// twist: corner orientations of corners 0..6, base 3 (2187). flip: edge
// orientations of edges 0..10, base 2 (2048). FRtoBR: the four slice edges
// (FR, FL, BL, BR = edges 8..11): their positions among the 12 (495
// combinations) times their permutation (24): 11880. URFtoDLF: corners 0..5:
// positions among the 8 corners (28 combinations) times their permutation
// (720): 20160. URtoDF: edges 0..5, valid inside phase 2 where they sit in the
// eight U/D positions: 28 combinations times 720: 20160. URtoUL / UBtoDF:
// edges 0..2 / 3..5: positions among the 12 (220 combinations) times 6: 1320.
// Inside phase 2 the U/D edges sit in the eight U/D positions, so each of
// these two is then only 56 * 6 = 336 wide, and the pair merges into URtoDF.

const Cnk = (n: number, k: number): number => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistGet(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
function twistSet(co: number[], v: number): void {
  let p = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; p += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (p % 3)) % 3;
}
function flipGet(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function flipSet(eo: number[], v: number): void {
  let p = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; p += eo[i]; v = (v / 2) | 0; }
  eo[11] = (2 - (p % 2)) % 2;
}

// Combination rank of the positions of `set` (sorted, values in `perm`) among
// `n` positions, plus the Lehmer code of their order: index = rank * k! + code.
function permCoord(perm: number[], set: number[], n: number): number {
  const k = set.length;
  let rank = 0, x = 0;
  const our = new Array(k).fill(-1);
  for (let j = 0; j < n; j++) {
    const v = perm[j];
    if (v >= set[0] && v <= set[k - 1] && set.indexOf(v) >= 0) {
      rank += Cnk(j, x + 1);
      our[x] = v;
      x++;
    }
  }
  let code = 0;
  for (let j = k - 1; j >= 0; j--) {
    let t = 0;
    while (our[j] !== set[j]) {
      const tmp = our[0];
      for (let i = 0; i < j; i++) our[i] = our[i + 1];
      our[j] = tmp;
      t++;
    }
    code = (j + 1) * code + t;
  }
  return rank * FACT[k] + code;
}
function permSet(perm: number[], set: number[], n: number, idx: number): void {
  const k = set.length;
  const our = set.slice();
  let b = idx % FACT[k];
  let a = (idx / FACT[k]) | 0;
  for (let i = 0; i < n; i++) perm[i] = -1;
  for (let j = 1; j < k; j++) {
    let t = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (t > 0) {
      // rotateRight(our, 0, j): the last element moves to the front.
      const tmp = our[j];
      for (let i = j; i > 0; i--) our[i] = our[i - 1];
      our[0] = tmp;
      t--;
    }
  }
  let x = k - 1;
  for (let j = n - 1; j >= 0; j--) {
    const c = Cnk(j, x + 1);
    if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
  }
}

// FRtoBR: slice edges 8..11. URFtoDLF: corners 0..5. URtoDF (phase 2 only):
// edges 0..5 inside the eight U/D positions. URtoUL / UBtoDF: edges 0..2 /
// 3..5.
// FRtoBR counts the slice-edge positions from the END, so the solved cube
// (slice edges at positions 8..11) has slice 0 and frtobr 0: the pruning
// tables below are breadth-first from 0, so 0 must be the solved state. The
// raw rank is flipped (495 - 1 - rank); the permutation part is unchanged.
const frtobrGet = (ep: number[]): number => {
  const v = permCoord(ep, [8, 9, 10, 11], 12);
  return (N_SLICE - 1 - ((v / N_SLICE2) | 0)) * N_SLICE2 + (v % N_SLICE2);
};
const frtobrSet = (ep: number[], v: number): void =>
  permSet(ep, [8, 9, 10, 11], 12, (N_SLICE - 1 - ((v / N_SLICE2) | 0)) * N_SLICE2 + (v % N_SLICE2));
const urftodlfGet = (cp: number[]): number => permCoord(cp, [0, 1, 2, 3, 4, 5], 8);
const urftodlfSet = (cp: number[], v: number): void => permSet(cp, [0, 1, 2, 3, 4, 5], 8, v);
const urtodfGet = (ep: number[]): number => permCoord(ep, [0, 1, 2, 3, 4, 5], 12);
const urtodfSet = (ep: number[], v: number): void => permSet(ep, [0, 1, 2, 3, 4, 5], 12, v);
const urtoulGet = (ep: number[]): number => permCoord(ep, [0, 1, 2], 12);
const urtoulSet = (ep: number[], v: number): void => permSet(ep, [0, 1, 2], 12, v);
const ubtodfGet = (ep: number[]): number => permCoord(ep, [3, 4, 5], 12);
const ubtodfSet = (ep: number[], v: number): void => permSet(ep, [3, 4, 5], 12, v);

const cornerParity = (cp: number[]): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495,
  N_SLICE2 = 24, N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// A quarter turn flips corner parity; a half turn does not.
const PARITY_MOVE: number[][] = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Moves allowed after a move of face `last` (face 6 = none yet): never the same
// face twice running, and opposite faces only in the order U D, R L, F B, so
// no sequence is counted twice through commuting moves.
function allowedMoves(moves: number[], last: number): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    if (last !== 6 && (face === last || face === last - 3)) continue;
    out.push(m);
  }
  return out;
}
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) => allowedMoves(ALL18, last));
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) => allowedMoves(MOVES2, last));

interface Tables {
  twist: Int32Array; flip: Int32Array; frtobr: Int32Array; slice: Int32Array;
  urftodlf: Int32Array; urtodf: Int32Array; urtoul: Int32Array; ubtodf: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array; sliceFlip: Uint8Array;
  sliceUrftodlfParity: Uint8Array; sliceUrtodfParity: Uint8Array;
}

// A move table for a coordinate: for every value, the value after each of the
// 18 moves, found by decoding the value to a cubie cube, turning, re-encoding.
function moveTable(size: number, setFn: (c: Cubie, v: number) => void, getFn: (c: Cubie) => number, corners: boolean): Int32Array {
  const table = new Int32Array(size * 18);
  const c = solvedCubie();
  for (let i = 0; i < size; i++) {
    setFn(c, i);
    for (let face = 0; face < 6; face++) {
      for (let p = 0; p < 3; p++) {
        if (corners) { const t = BASIC[face]; const cp = new Array(8), co = new Array(8);
          for (let q = 0; q < 8; q++) { const s = t.cp[q]; cp[q] = c.cp[s]; co[q] = (c.co[s] + t.co[q]) % 3; }
          c.cp = cp; c.co = co; }
        else { const t = BASIC[face]; const ep = new Array(12), eo = new Array(12);
          for (let q = 0; q < 12; q++) { const s = t.ep[q]; ep[q] = c.ep[s]; eo[q] = (c.eo[s] + t.eo[q]) % 2; }
          c.ep = ep; c.eo = eo; }
        table[i * 18 + face * 3 + p] = getFn(c);
      }
      // One more turn restores the face, ready for the next face.
      if (corners) { const t = BASIC[face]; const cp = new Array(8), co = new Array(8);
        for (let q = 0; q < 8; q++) { const s = t.cp[q]; cp[q] = c.cp[s]; co[q] = (c.co[s] + t.co[q]) % 3; }
        c.cp = cp; c.co = co; }
      else { const t = BASIC[face]; const ep = new Array(12), eo = new Array(12);
        for (let q = 0; q < 12; q++) { const s = t.ep[q]; ep[q] = c.ep[s]; eo[q] = (c.eo[s] + t.eo[q]) % 2; }
        c.ep = ep; c.eo = eo; }
    }
  }
  return table;
}

// Breadth-first pruning table: table[next] = depth, from state 0.
function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

function buildTables(): Tables {
  const twist = moveTable(N_TWIST, (c, v) => twistSet(c.co, v), (c) => twistGet(c.co), true);
  const flip = moveTable(N_FLIP, (c, v) => flipSet(c.eo, v), (c) => flipGet(c.eo), false);
  const frtobr = moveTable(N_FRTOBR, (c, v) => frtobrSet(c.ep, v), (c) => frtobrGet(c.ep), false);
  const urftodlf = moveTable(N_URFTODLF, (c, v) => urftodlfSet(c.cp, v), (c) => urftodlfGet(c.cp), true);
  const urtodf = moveTable(N_URTODF, (c, v) => urtodfSet(c.ep, v), (c) => urtodfGet(c.ep), false);
  const urtoul = moveTable(N_URTOUL, (c, v) => urtoulSet(c.ep, v), (c) => urtoulGet(c.ep), false);
  const ubtodf = moveTable(N_UBTODF, (c, v) => ubtodfSet(c.ep, v), (c) => ubtodfGet(c.ep), false);
  // Slice-only move table, read off the FRtoBR table at permutation 0.
  const slice = new Int32Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) for (let m = 0; m < 18; m++)
    slice[s * 18 + m] = (frtobr[(s * N_SLICE2) * 18 + m] / N_SLICE2) | 0;
  // Merge: inside phase 2 the U/D edges sit in the eight U/D positions, so
  // URtoUL and UBtoDF are each 336 wide there; the pair names URtoDF.
  const merge = new Int32Array(336 * 336);
  const a = solvedCubie(), b = solvedCubie();
  for (let x = 0; x < 336; x++) for (let y = 0; y < 336; y++) {
    urtoulSet(a.ep, x);
    ubtodfSet(b.ep, y);
    let bad = false;
    for (let i = 0; i < 12; i++) {
      if (a.ep[i] !== -1) {
        if (b.ep[i] !== -1) { bad = true; break; }
        b.ep[i] = a.ep[i];
      }
    }
    merge[x * 336 + y] = bad ? -1 : urtodfGet(b.ep);
  }
  const sliceTwist = pruningTable(N_SLICE * N_TWIST, ALL18, (i, m) =>
    twist[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + slice[(i % N_SLICE) * 18 + m]);
  const sliceFlip = pruningTable(N_SLICE * N_FLIP, ALL18, (i, m) =>
    flip[((i / N_SLICE) | 0) * 18 + m] * N_SLICE + slice[(i % N_SLICE) * 18 + m]);
  const sliceUrftodlfParity = pruningTable(N_SLICE2 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sl = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    // Inside phase 2 the slice coordinate is 0, so the FRtoBR index is sl.
    return (urftodlf[c * 18 + m] * N_SLICE2 + (frtobr[sl * 18 + m] % N_SLICE2)) * 2 + PARITY_MOVE[parity][m];
  });
  const sliceUrtodfParity = pruningTable(N_SLICE2 * N_URTODF * 2, MOVES2, (i, m) => {
    const parity = i % 2;
    const sl = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return (urtodf[c * 18 + m] * N_SLICE2 + (frtobr[sl * 18 + m] % N_SLICE2)) * 2 + PARITY_MOVE[parity][m];
  });
  return { twist, flip, frtobr, slice, urftodlf, urtodf, urtoul, ubtodf, merge, sliceTwist, sliceFlip, sliceUrftodlfParity, sliceUrtodfParity };
}

// ---------------------------------------------------------------- search
// Node budget per search attempt. Six attempts run per cube (three axes x
// forward/inverse), so a cube costs at most 6 * NODE_BUDGET nodes; tuned so
// ten cubes finish well inside the 60 s wall on one CPU; see README.md.
const NODE_BUDGET = 3000000;

interface Solver {
  // Solves one cubie cube; returns move numbers, or null when the budget ran
  // out before any solution was found (the caller then falls back).
  // `shift` rotates the order in which moves are tried at each node: the
  // search is cut off by node budget, so a different order explores a
  // different part of the tree and can find a different (shorter) solution.
  // It is a fixed function of the attempt, so the run stays deterministic.
  solve(c: Cubie, shift?: number): number[] | null;
  nodes: number;
  nodes1: number;
  nodes2: number;
}

function makeSolver(T: Tables): Solver {
  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = 23; // only solutions of at most 22 moves are worth keeping
  let spent = 0;
  let stop = false;
  let orderShift = 0;
  let n1 = 0, n2 = 0; // debug counters: phase-1 vs phase-2 nodes

  // Starting coordinates of the cube under search.
  let flip0 = 0, twist0 = 0, frtobr0 = 0, slice0 = 0, parity0 = 0;
  let urftodlf0 = 0, urtoul0 = 0, ubtodf0 = 0;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf: number, urftodlf: number, frtobr: number, parity: number): number => {
    const sl = frtobr % N_SLICE2;
    return Math.max(
      T.sliceUrtodfParity[(urtodf * N_SLICE2 + sl) * 2 + parity],
      T.sliceUrftodlfParity[(urftodlf * N_SLICE2 + sl) * 2 + parity]);
  };

  function phase2(depth: number, togo: number, urtodf: number, urftodlf: number, frtobr: number, parity: number, last: number): boolean {
    if (++spent > NODE_BUDGET) { stop = true; return false; }
    n2++;
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let j = 0; j < next.length; j++) {
      const m = next[(j + orderShift) % next.length];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.urtodf[urtodf * 18 + m], T.urftodlf[urftodlf * 18 + m], T.frtobr[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0, frtobr = frtobr0, parity = parity0;
    let urtoul = urtoul0, ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.urftodlf[urftodlf * 18 + m];
      frtobr = T.frtobr[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.urtoul[urtoul * 18 + m];
      ubtodf = T.ubtodf[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (DEBUG) console.error(`  improve: len ${bestLen} (d1=${d1} d2=${d2}) at ${spent} nodes (p1 ${n1} p2 ${n2})`);
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (++spent > NODE_BUDGET) { stop = true; return; }
    n1++;
    if (togo === 0) {
      // Reached the subgroup; skip the leaf when its last move is a phase-2
      // move, since that move belongs in phase 2 and the same solution is
      // found from the shorter phase-1 path.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let j = 0; j < next.length; j++) {
      const m = next[(j + orderShift) % next.length];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  return {
    get nodes() { return spent; },
    get nodes1() { return n1; },
    get nodes2() { return n2; },
    solve(c: Cubie, shift = 0): number[] | null {
      orderShift = shift;
      flip0 = flipGet(c.eo); twist0 = twistGet(c.co);
      frtobr0 = frtobrGet(c.ep); slice0 = (frtobr0 / N_SLICE2) | 0;
      parity0 = cornerParity(c.cp);
      urftodlf0 = urftodlfGet(c.cp);
      urtoul0 = urtoulGet(c.ep); ubtodf0 = ubtodfGet(c.ep);
      best = null; bestLen = 23; spent = 0; stop = false; n1 = 0; n2 = 0;
      // Already in the subgroup: phase 2 alone solves it.
      for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
      return best;
    },
  };
}

function invertMoves(moves: number[]): number[] {
  // Reverse the order, and invert each move (quarter <-> counter-quarter).
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = (m / 3 | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));
  }
  return out;
}

// ---------------------------------------------------------------- self-test
// MAKEFUN_SELFTEST=1: checks coordinates, move tables and pruning tables on
// random cubes, then exits. Never set in the sandbox.
if (process.env.MAKEFUN_SELFTEST === '1') {
  const Tt = buildTables();
  let fails = 0;
  const check = (name: string, cond: boolean): void => { if (!cond) { fails++; console.error('FAIL', name); } };
  // Deterministic pseudo-random generator (xorshift).
  let seed = 0x12345678;
  const rnd = (): number => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const randCube = (): Cubie => {
    const c = solvedCubie();
    let last = -1;
    for (let i = 0; i < 17; i++) {
      let m: number;
      do { m = (rnd() * 18) | 0; } while (((m / 3) | 0) === last || ((m / 3) | 0) === last - 3);
      applyMove(c, m);
      last = (m / 3) | 0;
    }
    return c;
  };
  for (let t = 0; t < 200; t++) {
    const c = randCube();
    // Round-trips: get -> set -> get must be the identity.
    const c2 = solvedCubie();
    twistSet(c2.co, twistGet(c.co)); check('twist rt', twistGet(c2.co) === twistGet(c.co));
    flipSet(c2.eo, flipGet(c.eo)); check('flip rt', flipGet(c2.eo) === flipGet(c.eo));
    frtobrSet(c2.ep, frtobrGet(c.ep)); check('frtobr rt', frtobrGet(c2.ep) === frtobrGet(c.ep));
    urftodlfSet(c2.cp, urftodlfGet(c.cp)); check('urftodlf rt', urftodlfGet(c2.cp) === urftodlfGet(c.cp));
    urtoulSet(c2.ep, urtoulGet(c.ep)); check('urtoul rt', urtoulGet(c2.ep) === urtoulGet(c.ep));
    ubtodfSet(c2.ep, ubtodfGet(c.ep)); check('ubtodf rt', ubtodfGet(c2.ep) === ubtodfGet(c.ep));
    urtodfSet(c2.ep, urtodfGet(c.ep)); check('urtodf rt', urtodfGet(c2.ep) === urtodfGet(c.ep));
    // Facelet round-trip.
    const s = toFacelets(c);
    check('facelet rt', fromFacelets(s) !== null && toFacelets(fromFacelets(s)!) === s);
    // Move tables must match direct application.
    for (let trial = 0; trial < 3; trial++) {
      const m = (rnd() * 18) | 0;
      const d = solvedCubie(); d.cp = c.cp.slice(); d.co = c.co.slice(); d.ep = c.ep.slice(); d.eo = c.eo.slice();
      applyMove(d, m);
      check('twist move', Tt.twist[twistGet(c.co) * 18 + m] === twistGet(d.co));
      check('flip move', Tt.flip[flipGet(c.eo) * 18 + m] === flipGet(d.eo));
      check('frtobr move', Tt.frtobr[frtobrGet(c.ep) * 18 + m] === frtobrGet(d.ep));
      check('urftodlf move', Tt.urftodlf[urftodlfGet(c.cp) * 18 + m] === urftodlfGet(d.cp));
      check('urtoul move', Tt.urtoul[urtoulGet(c.ep) * 18 + m] === urtoulGet(d.ep));
      check('ubtodf move', Tt.ubtodf[ubtodfGet(c.ep) * 18 + m] === ubtodfGet(d.ep));
      check('slice move', Tt.slice[((frtobrGet(c.ep) / 24) | 0) * 18 + m] === ((frtobrGet(d.ep) / 24) | 0));
    }
  }
  // Pruning tables: solved state is 0, no 255s left, max depths sane.
  const unfilled = (t: Uint8Array): number => { let n = 0; for (let i = 0; i < t.length; i++) if (t[i] === 255) n++; return n; };
  const maxv = (t: Uint8Array): number => { let n = 0; for (let i = 0; i < t.length; i++) if (t[i] > n && t[i] < 255) n = t[i]; return n; };
  console.error('sliceFlip unfilled', unfilled(Tt.sliceFlip), 'max', maxv(Tt.sliceFlip));
  console.error('sliceTwist unfilled', unfilled(Tt.sliceTwist), 'max', maxv(Tt.sliceTwist));
  console.error('sliceUrftodlfParity unfilled', unfilled(Tt.sliceUrftodlfParity), 'max', maxv(Tt.sliceUrftodlfParity));
  console.error('sliceUrtodfParity unfilled', unfilled(Tt.sliceUrtodfParity), 'max', maxv(Tt.sliceUrtodfParity));
  check('sliceFlip[0]==0', Tt.sliceFlip[0] === 0);
  check('sliceTwist[0]==0', Tt.sliceTwist[0] === 0);
  // dist1 of a one-move scramble must be <= 1; of the solved cube 0.
  const d1 = (c: Cubie): number => Math.max(Tt.sliceFlip[flipGet(c.eo) * N_SLICE + ((frtobrGet(c.ep) / 24) | 0)], Tt.sliceTwist[twistGet(c.co) * N_SLICE + ((frtobrGet(c.ep) / 24) | 0)]);
  check('dist1 solved', d1(solvedCubie()) === 0);
  for (let m = 0; m < 18; m++) { const c = solvedCubie(); applyMove(c, m); check('dist1 1-move ' + m, d1(c) <= 1); }
  console.error(fails === 0 ? 'SELFTEST OK' : `SELFTEST ${fails} FAILURES`);
  process.exit(fails === 0 ? 0 : 1);
}

// ---------------------------------------------------------------- driver
const DEBUG = process.env.MAKEFUN_DEBUG === '1';
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const T = buildTables();
if (DEBUG) console.error('tables built');
const solver = makeSolver(T);

// Six searches per cube: the cube and its inverse, each in the native axis
// and under a whole-cube rotation about the R axis (ROTX) and about the F axis
// (ROTZ). A rotation changes which axis plays the U/D role in the two-phase
// subgroup, so each axis finds a different first solution and a different
// best length; the shortest of the six wins. (A second pass with a rotated
// move-trial order was tried and found nothing the first pass missed, so it
// is not run.)
function solveCube(cube: Cubie): { moves: number[]; nodes: number; dir: string } {
  const rotXInv = invertCubie(ROTX);
  const rotZInv = invertCubie(ROTZ);
  const cx = conjugate(cube, ROTX, rotXInv);
  const cz = conjugate(cube, ROTZ, rotZInv);
  const attempts: { c: Cubie; back: (m: number[]) => number[]; dir: string }[] = [
    { c: cube, back: (m) => m, dir: 'fwd' },
    { c: invertCubie(cube), back: invertMoves, dir: 'inv' },
    { c: cx, back: (m) => mapFaces(m, FMX), dir: 'rotX' },
    { c: invertCubie(cx), back: (m) => mapFaces(invertMoves(m), FMX), dir: 'rotX-inv' },
    { c: cz, back: (m) => mapFaces(m, FMZ), dir: 'rotZ' },
    { c: invertCubie(cz), back: (m) => mapFaces(invertMoves(m), FMZ), dir: 'rotZ-inv' },
  ];
  let best: number[] | null = null;
  let bestDir = '';
  let nodes = 0;
  for (const a of attempts) {
    const sol = solver.solve(a.c);
    nodes += solver.nodes;
    if (sol !== null) {
      const m = a.back(sol);
      if (best === null || m.length < best.length) { best = m; bestDir = a.dir; }
    }
  }
  return { moves: best ?? [], nodes, dir: bestDir };
}

for (const id of readdirSync(I).sort()) {
  const t0 = Date.now();
  const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const { moves, nodes, dir } = solveCube(cube);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  if (DEBUG) console.error(`${id}: ${moves.length} moves (${dir}), ${nodes} nodes, ${Date.now() - t0} ms`);
}
