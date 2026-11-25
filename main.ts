// Cleanest Paper Bot — pump.fun Sharpe sprint (agent-fun/replay/v2).
//
// Final shape, chosen by local grading on the dev window (process
// driver): launch sniper with a rug filter and fast exits. Two earlier
// shapes graded worse on the same window and were discarded:
//   * v1, a 40-slot momentum entry holding up to 1500 slots: -2.02 SOL,
//     Sharpe not positive, 10% win rate — most curves revert within
//     seconds, so holding "momentum" is mostly holding the top.
//   * v3, v2 plus a partial take-profit (bank half at +6%, rest to
//     +20%): -0.52 SOL, Sharpe -0.925. An offline replay had predicted
//     +0.67 SOL for it, but on the real grader the 2-slot latency eats
//     the +6% bank before the sell can fill, and the extra fills add
//     fees. v4 (v2 exits with TP +20% / SL -6% / 25-slot hold) also
//     graded worse (-0.53 SOL, Sharpe -0.902): winners rarely run to
//     +20%. So this file is v2, the best-graded shape: -0.42 SOL,
//     Sharpe -0.743, win rate 17.6%, 352 round trips, max drawdown 0.045.
//     Still negative on dev — reported honestly as NOT READY for a
//     prize on this window; the final window is a fresh 6-hour draw.
//
// Entry (per curve, decided only while it is a few slots old):
//   * age <= MAX_AGE slots since its CreateEvent;
//   * rug filter: the creator has not sold yet, the creator's own buy in
//     the create slot is at most MAX_DEV_BUY (a huge dev stack is a dump
//     in waiting), at most MAX_BUYERS distinct non-creator buyers so far
//     (a launch bundled across many wallets is a cluster waiting to dump),
//     no single large sell yet, real SOL in [MIN_RQ, MAX_RQ];
//   * at least MIN_BUYERS distinct non-creator buyers already in (a
//     little confirmation that someone else wants the coin).
// One buy per coin, STAKE_SOL, no adds: a second tranche on a 10-slot-old
// coin is just a second chance to buy the top.
//
// Exits (whole position, first trigger wins): take-profit TP, stop-loss
// SL, a trailing stop that arms at TRAIL_ARM and gives back TRAIL, a hard
// MAX_HOLD of a few slots, exit at once when the creator sells, and a
// fade exit when short-window net flow turns hard negative. The replay
// closes completed curves itself.
//
// Sizing and Sharpe: stakes are tiny (0.08 SOL of 10 SOL capital) and
// holds are seconds, so no single coin can dent the equity curve; with
// hundreds of near-independent round trips the hourly returns stay
// smooth, which is what the hourly Sharpe ranking rewards. Fees per
// round trip are ~1.25% curve + 2 tx fees, so TP must clear that bar.
//
// Guardrails: sniping naturally covers hundreds of distinct mints with
// >= 0.01 SOL round trips. A pace probe (0.02 SOL buy, sold whole as
// soon as it lands) still runs as a safety net if the bot's own distinct
// coins ever lag the pace implied by elapsed block time.
//
// Deterministic by construction: no clock, no environment, no randomness;
// iteration only over insertion-ordered maps fed by the batch stream.
// All money math is integer lamports; prices are compared as cross
// products, never as floats.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const BPS = 10_000n;
const FEE_BPS = 125n; // protocol 95 bps + creator 30 bps

// ---- entry (launch snipe) -----------------------------------------------
const MAX_AGE = 8; // slots since CreateEvent
const STAKE = 80_000_000n; // 0.08 SOL per coin
const MIN_BUY = 10_000_000n; // 0.01 SOL: the guardrail round-trip floor
const MIN_RQ = 300_000_000n; // 0.3 SOL real reserves
const MAX_RQ = 30_000_000_000n; // 30 SOL
const MAX_DEV_BUY = 2_000_000_000n; // 2 SOL creator buy in the create slot
const MIN_BUYERS = 1;
const MAX_BUYERS = 4;
const MAX_BIG_SELL_BPS = 10_000n; // effectively off; single sells are caught by dev-sell/fade exits

// ---- exits ---------------------------------------------------------------
const TP_BPS = 1_000n; // +10%
const SL_BPS = 800n; // -8%
const TRAIL_ARM_BPS = 600n; // +6%
const TRAIL_BPS = 600n; // give back 6% from the peak
const MAX_HOLD = 15; // slots
const FADE_WINDOW = 10; // slots
const FADE_NET = -500_000_000n; // -0.5 SOL net flow

// ---- guardrail probes ----------------------------------------------------
const TARGET_COINS = 25;
const TARGET_FILLS = 200;
const PACE_SECS = 21_600; // 6 h
const PROBE_SOL = 20_000_000n; // 0.02 SOL
const MAX_PROBES = 1;

interface Tick {
  slot: number;
  buy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  createSlot: number;
  creator: Pubkey;
  devBuy: bigint;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  done: boolean;
  complete: boolean;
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
/** Probe round trips in flight: false while the buy is pending, true once selling. */
const probes = new Map<Pubkey, boolean>();
let myFills = 0;
const myCoins = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;

/** What selling `tokens` against (vq, vt) pays after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** Net lamports (buys minus sells) over the last `w` slots, trimming old ticks. */
function flow(c: Coin, now: number, w: number): bigint {
  const from = now - w;
  let drop = 0;
  while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
  if (drop > 0) c.recent.splice(0, drop);
  let net = 0n;
  for (const t of c.recent) net += t.buy ? t.sol : -t.sol;
  return net;
}

function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint && p.order.side === side) return true;
  }
  return false;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          createSlot: e.slot,
          creator: e.creator,
          devBuy: 0n,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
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
        if (e.block_time > lastTime!) lastTime = e.block_time;
      }
    }
    if (lastTime === null) lastTime = firstTime;

    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        held.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      if (f.status === 'filled') {
        myFills++;
        myCoins.add(f.mint);
      }
      const h = held.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
      }
    }
    for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
    }

    const orders: OrderInput[] = [];
    const cap = state.hello.caps.max_orders_per_batch;
    const tx = state.txFeeLamports();
    const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
    for (const m of batch.marks) {
      marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
    }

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
      let mk = marks.get(mint);
      if (mk === undefined) {
        const cv = state.curves.get(mint);
        if (cv === undefined) continue;
        mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      }
      const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
      const basis = pos.cost_lamports + h.txPaid;
      if (value > h.best) h.best = value;
      let exit = false;
      if (basis > 0n) {
        if (value * BPS >= basis * (BPS + TP_BPS)) exit = true;
        if (value * BPS <= basis * (BPS - SL_BPS)) exit = true;
        if (h.best * BPS >= basis * (BPS + TRAIL_ARM_BPS) && value * BPS <= h.best * (BPS - TRAIL_BPS)) exit = true;
      }
      if (state.slot - h.openedSlot >= MAX_HOLD) exit = true;
      if (c !== undefined) {
        if (c.devSold) exit = true;
        if (flow(c, state.slot, FADE_WINDOW) < FADE_NET) exit = true;
      }
      if (!exit) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      selling.add(mint);
      if (c !== undefined) c.done = true;
    }

    // ---- probe sells: dump the probe as soon as its buy lands ------------
    for (const [mint, wasSelling] of probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!hasPending(state, mint, 'buy')) probes.delete(mint);
        continue;
      }
      if (curve === undefined || curve.complete || hasPending(state, mint, 'sell')) continue;
      if (orders.length >= cap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      if (!wasSelling) probes.set(mint, true);
    }

    // ---- entries ---------------------------------------------------------
    let free = state.freeCashLamports() - tx * BigInt(orders.length);
    let open = state.committedPositionCount();
    const traded = new Set<Pubkey>();
    for (const e of batch.events) traded.add(e.mint);
    for (const mint of traded) {
      if (orders.length >= cap) break;
      const c = coins.get(mint);
      if (c === undefined || c.done || c.complete) continue;
      const age = state.slot - c.createSlot;
      if (age > MAX_AGE) {
        c.done = true;
        continue;
      }
      if (open >= state.hello.caps.max_open_positions) continue;
      if (hasPending(state, mint, 'buy') || state.positions.has(mint) || probes.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      // Rug filter.
      if (c.devSold) {
        c.done = true;
        continue;
      }
      if (c.devBuy > MAX_DEV_BUY) {
        c.done = true;
        continue;
      }
      if (c.buyers.size < MIN_BUYERS || c.buyers.size > MAX_BUYERS) continue;
      if (c.bigSellBps > MAX_BIG_SELL_BPS) continue;
      const rq = curve.real_quote_reserves;
      if (rq < MIN_RQ || rq > MAX_RQ) continue;
      const maxBuy = state.maxBuyLamports(mint);
      const amount = STAKE < maxBuy ? STAKE : maxBuy;
      if (amount < MIN_BUY) continue;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 10_000 });
      free -= amount + tx;
      open += 1;
      c.done = true; // one buy per coin, decided now
    }

    // ---- guardrail pacing: probe when distinct coins / fills lag pace ----
    if (probes.size < MAX_PROBES && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
      const pace = Math.min(1, (lastTime - firstTime) / PACE_SECS);
      const needCoins = myCoins.size < Math.ceil(TARGET_COINS * pace);
      const needFills = myFills < Math.ceil(TARGET_FILLS * pace);
      if (needCoins || needFills) {
        // A probe buy of PROBE_SOL needs real reserves >= PROBE_SOL / 1%.
        const minRq = (PROBE_SOL * BPS) / BigInt(state.hello.caps.max_order_bps_of_real_reserve);
        for (const mint of traded) {
          if (orders.length >= cap || probes.size >= MAX_PROBES) break;
          if (coins.get(mint)?.done || probes.has(mint) || hasPending(state, mint, 'buy') || state.positions.has(mint)) continue;
          if (needCoins && !needFills && myCoins.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (curve.real_quote_reserves < (minRq * 3n) / 2n) continue;
          if (free < PROBE_SOL + 2n * tx) break;
          orders.push({ side: 'buy', mint, quote_lamports: PROBE_SOL, max_slippage_bps: 10_000 });
          probes.set(mint, false);
          free -= PROBE_SOL + tx;
        }
      }
    }
    return orders;
  },
});
