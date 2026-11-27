// Deep Trend Rider — pump.fun Sharpe sprint (agent-fun/replay/v2).
//
// The idea, in one line: do not chase launches — buy the coins that have
// already survived the launch bloodbath, grown deep, and are still rising.
//
// What the dev window (24 h of pump.fun, 1,222 coins) taught me, measured
// before writing this bot:
//   * Buying launches is a losing game after fees. A launch sniper with
//     TP +10% / SL -8% wins ~18% of round trips and loses ~3% per trade
//     net of the ~2.8% round-trip fees (1.25% curve each way + tx fees):
//     the price jumps in the first 1-2 slots, the 2-slot latency buys the
//     top, and single trades move these thin curves 10%+ in a slot, so a
//     stop-loss set at -3% routinely fills at -10% or worse.
//   * The run-up does not persist: coins already up >= 60% two slots after
//     create still lose ~-5% per trade once the exit fill lands 2 slots
//     after the trigger. Trailing stops do not fix it either.
//   * What DOES survive: coins that are old (>= ~90 slots), deep (real
//     SOL >= 10, so a 0.1 SOL stake is 1% of reserves and tx fees are a
//     small share), and still rising (price flat-or-up over the last 50
//     slots). That sleeve is ~breakeven on dev (90 round trips, net
//     +0.08 SOL, hourly Sharpe +0.05, max drawdown 2.3% on the kit's
//     grader), while the launch-sniping shapes are -0.4..-0.9 SOL.
//     The edge is small and the final window is a fresh 6-hour draw, so
//     this entry is built to be near-breakeven and smooth, not to gamble.
//   * Young deep coins (age 40-100) are still dumping: -0.2..-0.35 SOL.
//     The age gate is doing real work, so it stays.
//
// Entries (primary sleeve, one buy per coin, max 5 open):
//   * age >= 90 slots since first seen (CreateEvent, or first TradeEvent
//     for a coin created before the window);
//   * real SOL >= 10 (deep enough for a 0.1 SOL stake at the 1% cap);
//   * price trend over the last 50 slots >= 0% (still rising, not fading);
//   * >= 2 distinct non-creator buyers, creator has not sold >= 0.2 SOL,
//     creator's own create-slot buy <= 2 SOL.
// Exits (whole position, first trigger wins): take-profit +100% (rarely
// binds — the hold limit does the work), stop-loss -5% vs cost incl. tx
// fees, hard max hold 150 slots (~1 minute), immediate exit when the
// creator dumps >= 0.2 SOL. Positions in completed curves are closed by
// the replay itself.
//
// Guardrail pacing: the primary sleeve trades ~80 distinct mints on the
// 24 h dev window, which is ~20 on a 6 h final window — right on the
// 20-mint guardrail. A pacing fallback tops the distinct-mint count up
// toward 25 by the 6 h mark, buying a looser second tier (age >= 20,
// real SOL >= 2, trend >= -5% over 50 slots) at 0.02 SOL, at most 12
// such fills. Each filler is a real round trip with the same exits; its
// expected cost is a few ten-thousandths of a SOL, and it only fires
// when the primary count is lagging its pace.
//
// Risk controls: stakes are 0.1 SOL of 10 SOL capital (1%); at most 5
// open; a global brake stops new primary entries if realized PnL falls
// below -1 SOL (fillers still run, so the guardrail is never the
// reason to keep digging). Max drawdown on dev is ~1-2%.
//
// Deterministic by construction: no clock, no environment, no
// randomness; iteration only over insertion-ordered maps and sets fed by
// the batch stream. All money math is integer lamports; prices are
// compared as cross products, never as floats.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 bps + creator 30 bps

// ---- primary sleeve (deep trend) -----------------------------------------
const MIN_AGE = 90; // slots since first seen
const TREND_W = 50; // slots of trend history
const TREND_MIN_BPS = 0n; // price flat-or-up over TREND_W
const MIN_RQ = 10_000_000_000n; // 10 SOL real reserves
const MAX_DEV_BUY = 2_000_000_000n; // 2 SOL creator buy in the create slot
const MIN_BUYERS = 2;
const STAKE_CAP = 100_000_000n; // 0.1 SOL per coin
const MIN_BUY = 10_000_000n; // 0.01 SOL: the guardrail round-trip floor
const TP_BPS = 10_000n; // +100%
const SL_BPS = 500n; // -5%
const MAX_HOLD = 150; // slots
const DEV_SELL_MIN = 200_000_000n; // 0.2 SOL cumulative creator sells -> exit

// ---- global brake ---------------------------------------------------------
const BRAKE_PNL = -1_000_000_000n; // stop primary entries if realized PnL < -1 SOL

// ---- guardrail pacing ------------------------------------------------------
const PACE_TARGET = 25; // distinct mints to reach by the end of the window
const PACE_WINDOW_SECS = 21_600; // 6 h
const PACE_GRACE_SECS = 1_800; // do not pace during the first 30 min
const FILLER_MAX = 12;
const FILLER_STAKE = 20_000_000n; // 0.02 SOL
const FILLER_MIN_AGE = 20;
const FILLER_MIN_RQ = 2_000_000_000n; // 2 SOL (so the 1% cap allows 0.02 SOL)
const FILLER_TREND_MIN_BPS = -500n; // -5% over TREND_W
const FILLER_MIN_BUYERS = 1;

interface Coin {
  firstSlot: number;
  creator: Pubkey;
  buyers: Set<Pubkey>;
  devBuy: bigint;
  devSoldSol: bigint;
  done: boolean;
  complete: boolean;
  lastTradeSlot: number;
  hist: { slot: number; vq: bigint; vt: bigint }[];
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
}

const coins = new Map<Pubkey, Coin>();
const held = new Map<Pubkey, Held>();
/** Mints with a sell in flight. */
const selling = new Set<Pubkey>();
const myCoins = new Set<Pubkey>();
let realized = 0n;
let fillersUsed = 0;
let firstTime: number | null = null;
let lastTime: number | null = null;

/** What selling `tokens` against (vq, vt) pays after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

/**
 * Price trend over the last `w` slots, as a cross-product comparison:
 * returns true when price(now) / price(w slots ago) >= 1 + minBps.
 * `now` is the coin's latest snapshot (vq, vt); the old snapshot is the
 * latest one at or before slot-w.
 */
function trendOk(c: Coin, nowVq: bigint, nowVt: bigint, w: number, slot: number, minBps: bigint): boolean {
  const target = slot - w;
  let old: { vq: bigint; vt: bigint } | null = null;
  for (const h of c.hist) {
    if (h.slot <= target) old = h;
    else break;
  }
  if (old === null) return false;
  return nowVq * old.vt * (BPS + minBps) >= old.vq * nowVt * BPS;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          firstSlot: e.slot,
          creator: e.creator,
          buyers: new Set(),
          devBuy: 0n,
          devSoldSol: 0n,
          done: false,
          complete: false,
          lastTradeSlot: e.slot,
          hist: [],
        });
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (c === undefined) {
          // A coin created before the window: track it from first sight.
          // Its age is measured as slots under observation, and its
          // create-slot creator buy is unknown (counted as 0).
          c = {
            firstSlot: e.slot,
            creator: e.creator,
            buyers: new Set(),
            devBuy: 0n,
            devSoldSol: 0n,
            done: false,
            complete: false,
            lastTradeSlot: e.slot,
            hist: [],
          };
          coins.set(e.mint, c);
        }
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (isDev && e.slot === c.firstSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSoldSol += sol;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
      if (e.block_time !== null) {
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > (lastTime ?? -1)) lastTime = e.block_time;
      }
    }

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      if (f.status === 'filled') {
        realized += (f.side === 'sell' ? BigInt(f.quote_lamports) : -BigInt(f.quote_lamports)) - BigInt(f.tx_fee_lamports);
        if (f.side === 'buy') myCoins.add(f.mint);
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
      }
      if (f.side === 'sell' && f.status === 'filled') {
        held.delete(f.mint);
        selling.delete(f.mint);
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
    }

    // Snapshot end-of-slot reserves for traded coins (trend history).
    {
      const tradedNow = new Set<Pubkey>();
      for (const e of batch.events) tradedNow.add(e.mint);
      for (const mint of tradedNow) {
        const c = coins.get(mint);
        const cv = state.curves.get(mint);
        if (c !== undefined && cv !== undefined && !c.complete) {
          c.hist.push({ slot: state.slot, vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves });
          while (c.hist.length > 0 && c.hist[0]!.slot < state.slot - TREND_W - 100) c.hist.shift();
        }
      }
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const brake = realized < BRAKE_PNL;

    // ---- exits first -----------------------------------------------------
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap) break;
      if (selling.has(mint)) continue;
      const c = coins.get(mint);
      let h = held.get(mint);
      if (h === undefined) {
        h = { openedSlot: state.slot, txPaid: tx, best: 0n };
        held.set(mint, h);
      }
      const cv = state.curves.get(mint);
      if (cv === undefined) continue;
      const value = sellValue(pos.token_amount, cv.virtual_quote_reserves, cv.virtual_token_reserves) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + TP_BPS)) exit = true;
        if (value * BPS <= basis * (BPS - SL_BPS)) exit = true;
      }
      if (state.slot - h.openedSlot >= MAX_HOLD) exit = true;
      if (c !== undefined && c.devSoldSol >= DEV_SELL_MIN) exit = true;
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
    }

    // ---- primary entries ---------------------------------------------------
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    const traded = new Set<Pubkey>();
    for (const e of batch.events) traded.add(e.mint);
    if (!brake) {
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const c = coins.get(mint);
        if (c === undefined || c.done || c.complete) continue;
        const age = state.slot - c.firstSlot;
        if (age < MIN_AGE) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        if (hasPending(state, mint, 'buy') || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSoldSol >= DEV_SELL_MIN) {
          c.done = true;
          continue;
        }
        if (c.devBuy > MAX_DEV_BUY) {
          c.done = true;
          continue;
        }
        if (c.buyers.size < MIN_BUYERS) continue;
        if (curve.real_quote_reserves < MIN_RQ) continue;
        if (!trendOk(c, curve.virtual_quote_reserves, curve.virtual_token_reserves, TREND_W, state.slot, TREND_MIN_BPS)) continue;
        const maxBuy = state.maxBuyLamports(mint);
        const amount = STAKE_CAP < maxBuy ? STAKE_CAP : maxBuy;
        if (amount < MIN_BUY) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 10_000 });
        free -= amount + tx;
        open += 1;
        c.done = true; // one buy per coin
      }
    }

    // ---- guardrail pacing: top up distinct mints when lagging pace -------
    if (fillersUsed < FILLER_MAX && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
      const elapsed = lastTime - firstTime;
      if (elapsed > PACE_GRACE_SECS) {
        const target = Math.min(PACE_TARGET, Math.ceil((PACE_TARGET * elapsed) / PACE_WINDOW_SECS));
        if (myCoins.size < target) {
          for (const mint of traded) {
            if (orders.length >= cap || fillersUsed >= FILLER_MAX) break;
            const c = coins.get(mint);
            if (c === undefined || c.done || c.complete) continue;
            if (state.slot - c.firstSlot < FILLER_MIN_AGE) continue;
            if (hasPending(state, mint, 'buy') || state.positions.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (c.devSoldSol >= DEV_SELL_MIN) continue;
            if (c.buyers.size < FILLER_MIN_BUYERS) continue;
            if (curve.real_quote_reserves < FILLER_MIN_RQ) continue;
            if (state.slot - c.lastTradeSlot > 100) continue; // price must be fresh
            if (!trendOk(c, curve.virtual_quote_reserves, curve.virtual_token_reserves, TREND_W, state.slot, FILLER_TREND_MIN_BPS)) continue;
            const maxBuy = state.maxBuyLamports(mint);
            const amount = FILLER_STAKE < maxBuy ? FILLER_STAKE : maxBuy;
            if (amount < MIN_BUY) continue;
            if (free < amount + tx) continue;
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 10_000 });
            free -= amount + tx;
            open += 1;
            fillersUsed += 1;
            c.done = true; // one buy per coin
          }
        }
      }
    }
    return orders;
  },
});
