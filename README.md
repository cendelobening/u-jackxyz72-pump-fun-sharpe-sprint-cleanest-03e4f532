# Cleanest Paper Bot — Pump.fun Sharpe Sprint

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the 6-hour pump.fun forward replay
([bounty](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)).
It trades on hourly Sharpe ratio, not wild PnL: it buys only mature curves
with broad, accelerating buy pressure, buys small, pyramids only into
strength, and cuts losers fast with a stop-loss and trailing stop. Tiny
pace probes keep the run above the 20-distinct-mint guardrail.

- Entrypoint: `main.ts` (Node 22, stdlib only; the replay shim is vendored
  in `vendor/makefun-bot.ts`).
- Capital: 10 SOL paper. Max 5 open positions. No shorts, no leverage.
- Strategy: momentum entry (40-slot window, ≥4 buys from ≥4 wallets, net
  inflow ≥0.6 SOL, price +4%…+120% and near its window high, accelerating),
  0.06 SOL first buy pyramiding to 0.30 SOL, 15% stop-loss, 25% trailing
  stop, 1500-slot max hold, 0.02 SOL guardrail probes.
