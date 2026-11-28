[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Blxy259911/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Blxy259911/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# png-squeeze-01-run-20261127

Losslessly squeeze 1280x720 RGBA screenshots into the smallest valid PNG, for the [make.fun Squeeze screenshots into the smallest PNG bounty](https://make.fun/bounty/png-squeeze-01-run-20261127).

`main.ts` (Node 22, standard library only) decodes each screenshot with its own PNG decoder, then re-encodes it: colour-type reduction (palette / grey / RGB / RGBA / tRNS key), per-row brute-force filter choice against the preceding 32 KiB, and zlib level 9 / memLevel 9. Deterministic, no network, no clock, no randomness.

Practice score 700,828 (house baseline 420,399).

## Run it

```sh
node main.ts
```

## License

MIT
