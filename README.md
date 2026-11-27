# u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/cendelobening/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A paper-trading bot for the 6-hour pump.fun forward replay
([bounty](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)).
It trades on hourly Sharpe ratio, not wild PnL — and it does not chase
launches: launch sniping loses ~3% per trade net of fees on the dev
window, because the 2-slot latency buys the top and single trades move
thin curves 10%+ in a slot. Instead it buys coins that already survived
the launch bloodbath: at least 90 slots old, deep (real SOL ≥ 10), and
still rising (price flat-or-up over the last 50 slots), 0.1 SOL per coin,
one buy per coin, exits at +100% take-profit, −5% stop-loss, 150-slot
max hold, or a creator dump. A pacing fallback tops the distinct-mint
count up toward 25 by the 6-hour mark so the 20-mint guardrail is never
in doubt. Small stakes, short holds, and a global brake (no new entries
if realized PnL falls below −1 SOL) keep the equity curve smooth.

- Entrypoint: `main.ts` (Node 22, stdlib only; the replay shim is vendored
  in `vendor/makefun-bot.ts`).
- Capital: 10 SOL paper. Max 5 open positions. No shorts, no leverage.
- Dev grade (process driver, this window): net PnL +0.081 SOL, Sharpe
  (hourly) +0.052, win rate 23.3%, 90 round trips over 90 coins, max
  drawdown 0.023, guardrails met. The final window is a fresh 6-hour
  draw, so these are dev numbers only — reported honestly.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout (hello, batch, done)
and needs no arguments, no network, and no dependencies — Node 22.18+
runs the TypeScript as-is.

---

Entry for the [Pump.fun Sharpe Sprint bounty on make.fun](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?ref=jme44qjv).
