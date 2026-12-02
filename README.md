# Nonogram Solver

[![competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/forwilson1-glitch/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/forwilson1-glitch/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver built for make.fun's
[Build the best nonogram solver, 2 December 2026](https://make.fun/bounty/nonogram-solver-01-run-20261202)
bounty ($150 prize pool).

## How it works

`main.ts` (Node 22, standard library only, no network) reads every instance
under `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`
(`#` filled, `.` empty, one line per row). It combines three techniques:

1. **Exact line solving.** For each row and column, a forward/backward DP
   over block placements finds every cell forced by that line's clue, and
   propagation repeats this until no line changes.
2. **Cell probing.** When propagation stalls, every unknown cell is tried
   both ways on a scratch copy; if one value contradicts (by propagation),
   the cell is fixed to the other value. Probing repeats until a round
   fixes nothing.
3. **Backtracking search.** If probing stalls too, the solver branches on
   the undecided line with the fewest placements, trying each placement in
   turn (falling back to a single cell when a line has too many
   placements), with propagation and probing at every node.

Everything is deterministic: there is no clock, no randomness, and the work
budget is counted in line solves, so two runs on the same set produce
byte-identical output. Each instance also gets its own work cap, so one hard
puzzle cannot starve the rest of the set.

## Practice-set result

On the kit's practice set (`practice/input`, 10 puzzles from 22x17 to 65x69)
the solver answers 6 of 10 (i001–i006, up to 49x40) in about 12 seconds on
this machine, well inside the 60-second wall budget. The four 60–70 puzzles
are random 50%-density grids where line solving fixes almost nothing and
every line still has over 100,000 placements after probing, so the search
cannot converge there within the budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT. See [LICENSE](LICENSE).
