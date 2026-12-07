[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/wk051420062-source/makefun-rubiks-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/wk051420062-source/makefun-rubiks-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

# Rubik's Cube solver — make.fun bounty "Build the best Rubik's Cube solver, 6 December 2026"

Entry: a single self-contained `main.ts` (Node 22, erasable TypeScript, Node
built-ins only, no dependencies). Run as `node /bot/main.ts`; reads
`/input/<id>/cube.txt`, writes `/output/<id>/solution.txt`.

## Algorithm

A from-scratch Kociemba two-phase solver:

- Cubie model (corner/edge permutation + orientation), all coordinates
  (twist 2187, flip 2048, FRtoBR 11880, URFtoDLF 20160, URtoDF 20160,
  URtoUL/UBtoDF 1320 each), move tables and pruning tables (slice×twist,
  slice×flip, slice-perm×corner-perm, slice-perm×edge-perm) built by BFS at
  startup (~2 s).
- IDA* phase 1 into the subgroup <U, D, R2, F2, L2, B2>, then optimal phase 2.
  After the first solution is found the search keeps going for shorter ones
  until a fixed **node budget** (never the wall clock) is spent, so two runs
  produce byte-identical output.
- Six searches per cube, shortest wins: the cube and its inverse, each in the
  native axis and under a whole-cube rotation about the R axis (ROTX) and
  about the F axis (ROTZ). A rotation changes which axis plays the U/D role
  in the two-phase subgroup, so each axis finds a different first solution
  and a different best length.
- Node budget: 3,000,000 nodes per attempt (18,000,000 per cube worst case).

## Whole-cube rotations

ROTX (+90° about the R axis: U→F, F→D, D→B, B→U) and ROTZ (−90° about the
F axis: U→R, R→D, D→L, L→U) were derived from the facelet 3-D geometry
(each facelet = a 3-D point plus its face normal; a rotation maps both) and
verified in `/tmp/rotations.mjs`:

- R⁴ = I for both rotations; face maps match the geometry.
- Conjugation round-trip on 50 random cubes per rotation: a solution for the
  cube, with each move's face mapped by the rotation's inverse face map,
  solves the conjugated cube; mapping a conjugated solution back by the
  rotation's face map solves the original cube.

## Results (kit grader, practice set)

| config | score / 10000 | avg moves | local time |
|---|---|---|---|
| house baseline two-phase 1.0.0 | 5854.05 | 21.8 | 2.1 s |
| this solver, 2 attempts × 5M nodes | 6924.37 | 19.4 | 5.2 s |
| this solver, 2 attempts × 20M nodes | 7029.92 | 19.1 | 16.1 s |
| **this solver, 6 attempts × 3M nodes (final)** | **7009.06** | **19.3** | **~9 s** |
| 6 attempts × 10M nodes (too slow to ship) | ~7114.5 | 19.1 | ~30 s |

Practice-set lengths (par in brackets): i001 19 (16), i002 20 (14),
i003 20 (15), i004 19 (14), i005 19 (16), i006 19 (14), i007 20 (16),
i008 19 (15), i009 20 (15), i010 16 (15). 10/10 solved.

Generalisation (three fresh random 10-cube sets drawn with the kit's own
scramble rules, scored with the kit's checker): 7480.1, 7134.0, 7617.4 —
all 30 cubes solved, average 17.9–19.0 moves.

Determinism: two runs on the practice set produce byte-identical outputs.
A second pass with a rotated move-trial order was tried and found nothing
the first pass missed, so it is not run.

## Files

- `main.ts` — the whole solver (32 KB).
- `README.md` — this file.

## Debug / self-test (never set in the sandbox)

- `MAKEFUN_DEBUG=1` — per-cube moves, winning direction, nodes, ms on stderr.
- `MAKEFUN_SELFTEST=1` — coordinate/table round-trips and pruning-table
  checks, then exits.
- `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` — override `/input` / `/output`.
