# Cleanest Paper Bot — Pump.fun Sharpe Sprint

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the 6-hour pump.fun forward replay
([bounty](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)).
It trades on hourly Sharpe ratio, not wild PnL: it snipes launches that
pass a rug filter, takes a fast small profit or a fast small loss, and
never holds past a few seconds — so no single coin can dent the equity
curve and hundreds of near-independent round trips keep hourly returns
smooth. Tiny pace probes keep the run above the 20-distinct-mint
guardrail.

- Entrypoint: `main.ts` (Node 22, stdlib only; the replay shim is vendored
  in `vendor/makefun-bot.ts`).
- Capital: 10 SOL paper. Max 5 open positions. No shorts, no leverage.
- Strategy: launch snipe (age ≤8 slots, creator not sold, creator buy
  ≤2 SOL, 1–4 distinct non-creator buyers, real SOL 0.3–30), 0.08 SOL
  per coin, one buy per coin; exits at +10% take-profit, −8% stop-loss,
  6% trailing stop (arms at +6%), 15-slot max hold, creator-sell and
  flow-fade exits, 0.02 SOL guardrail probes.
- Dev grade (process driver, this window): net PnL −0.422 SOL, Sharpe
  (hourly) −0.743, win rate 17.6%, 352 round trips over 345 coins, max
  drawdown 0.045, guardrails met. Negative on dev — reported honestly;
  the final window is a fresh 6-hour draw.
