// btc-race-4h-20261201-1000 — core-and-sleeve BTC scalper (agent-fun/bars-replay/v1).
//
// Strategy (one strategy, same behaviour on every window — no timestamp or
// dev-vs-race branching, no randomness, no wall clock, no network):
//   * CORE: on the first batch (seq 0) buy $850 of CBBTC (85% of the $1,000
//     start) in one order and hold it to the end of the window.
//   * CHURN SLEEVE: $101 per round trip. Buy only on timer bars — bar index
//     (0-based from the first batch of the window) divisible by 10 — and only
//     while no sleeve position is held and cash >= $101.
//     (Why $101, not the $100 minimum: a buy's 4 bps fee leaves the sleeve
//     worth $99.96 at its fill price, and the harness rejects a sell worth
//     under the $100 minimum notional unless it empties the whole position —
//     which a sleeve sell never does while the core is held. At $100 the
//     SL (-0.30%) and timeout exits could never fill. $101 keeps the sleeve
//     worth >= $100 at every exit trigger — $100.66 at the SL, $100.96 at the
//     fill price — so exits fill at the prices the design names.)
//   * SLEEVE EXIT (checked every bar after the sleeve fill): sell the whole
//     sleeve when close >= entry * 1.0050 (TP +0.50%), or close <= entry *
//     0.9970 (SL -0.30%), or >= 5 bars have passed since the fill bar.
//   * SAFETY HALT: if equity drawdown from its peak reaches 20%, sell every
//     position and stop trading for the rest of the window.
//   * max_slippage_bps = 300 on every order; at most 2 orders per reply.
// Position tracking comes only from the fills + account each batch reports:
// fills are applied before deciding, so a rejected order is retried on the
// next batch (core) or the next timer slot (sleeve) instead of assumed filled.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CORE_NOTIONAL = 850_000_000n; // $850 in quote units (quote_scale 6)
const SLEEVE_NOTIONAL = 101_000_000n; // $101 in quote units (see note above)
const MAX_SLIPPAGE_BPS = 300;
const TIMER_EVERY = 10; // sleeve buys only on bar index % 10 === 0
const HOLD_BARS = 5; // sleeve hold timeout, in bars since the fill bar
const HALT_DD_BPS = 2000n; // 20% equity drawdown from peak -> flatten + halt

// Take-profit / stop-loss on the sleeve, as exact integer ratios so the
// comparison itself never touches a float until the final ratio.
const TP_NUM = 10050n; // close >= entry * 10050 / 10000  (+0.50%)
const TP_DEN = 10000n;
const SL_NUM = 9970n; // close <= entry * 9970 / 10000   (-0.30%)
const SL_DEN = 10000n;

// --- tracked state (derived only from bars + fills + account) ----------------
let coreQty = 0n;
let sleeveQty = 0n;
let sleeveEntryPrice = 0n; // fill price of the sleeve entry (price_scale 5)
let sleeveEntryBar = -1; // bar index (batch seq) of the sleeve entry fill
let coreOrdered = false; // a core buy is out, awaiting its fill report
let sleeveBuyPending = false;
let sleeveSellPending = false;
let haltSellPending = false;
let halted = false;
let peakEquity = 0n;
let coreTries = 0;
let sleeveBuys = 0;
let sleeveSells = 0;
let haltTries = 0;

function applyFills(batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled') {
      // Rejected: clear the pending flag so the order can be retried.
      if (f.client_id.startsWith('core-')) coreOrdered = false;
      else if (f.client_id.startsWith('slvb-')) sleeveBuyPending = false;
      else if (f.client_id.startsWith('slvs-')) sleeveSellPending = false;
      else if (f.client_id.startsWith('halt-')) haltSellPending = false;
      continue;
    }
    const qty = BigInt(f.qty);
    if (f.side === 'buy') {
      if (f.client_id.startsWith('core-')) {
        coreQty += qty;
        coreOrdered = false;
      } else if (f.client_id.startsWith('slvb-')) {
        sleeveQty += qty;
        sleeveEntryPrice = BigInt(f.price);
        // NOTE: f.fill_bar / f.decided_bar are millisecond timestamps, NOT
        // bar indices — the fill is reported in the batch of the bar at whose
        // open it filled, so the fill bar index is this batch's seq.
        sleeveEntryBar = batch.seq;
        sleeveBuyPending = false;
      }
    } else {
      if (f.client_id.startsWith('slvs-')) {
        sleeveQty -= qty;
        sleeveSellPending = false;
      } else if (f.client_id.startsWith('halt-')) {
        coreQty = 0n;
        sleeveQty = 0n;
        haltSellPending = false;
      }
    }
  }
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  applyFills(batch);

  // Peak equity is tracked on the equity each batch reports (cash + position
  // at the latest close). The first batch sets the peak to the $1,000 start.
  if (state.equity > peakEquity) peakEquity = state.equity;

  const orders: OrderInput[] = [];
  const totalQty = coreQty + sleeveQty;

  // --- safety halt: 20% drawdown from peak -> flatten everything, stop. ----
  if (!halted && peakEquity > 0n) {
    const ddBps = ((peakEquity - state.equity) * 10000n) / peakEquity;
    if (ddBps >= HALT_DD_BPS) halted = true;
  }
  if (halted) {
    if (totalQty > 0n && !haltSellPending) {
      haltTries += 1;
      haltSellPending = true;
      orders.push({
        side: 'sell',
        symbol: SYMBOL,
        qty: totalQty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `halt-${haltTries}`,
      });
    }
    return orders;
  }

  // --- core: one $850 buy on the first batch; retry each batch if rejected. -
  if (coreQty === 0n && !coreOrdered) {
    coreTries += 1;
    coreOrdered = true;
    orders.push({
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: CORE_NOTIONAL,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: `core-${coreTries}`,
    });
  }

  // --- sleeve exit: TP +0.50% / SL -0.30% / hold >= 5 bars since fill. -----
  if (sleeveQty > 0n && !sleeveSellPending && sleeveEntryPrice > 0n) {
    const close = state.close(SYMBOL);
    if (close !== null) {
      const tpHit = close * TP_DEN >= sleeveEntryPrice * TP_NUM;
      const slHit = close * SL_DEN <= sleeveEntryPrice * SL_NUM;
      const timedOut = state.seq - sleeveEntryBar >= HOLD_BARS;
      if (tpHit || slHit || timedOut) {
        sleeveSells += 1;
        sleeveSellPending = true;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: sleeveQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: `slvs-${sleeveSells}`,
        });
      }
    }
  }

  // --- sleeve buy: timer bars only, no sleeve held, cash >= $101. ----------
  if (
    sleeveQty === 0n &&
    !sleeveBuyPending &&
    !sleeveSellPending &&
    state.seq % TIMER_EVERY === 0 &&
    state.cash >= SLEEVE_NOTIONAL
  ) {
    sleeveBuys += 1;
    sleeveBuyPending = true;
    orders.push({
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: SLEEVE_NOTIONAL,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
      client_id: `slvb-${sleeveBuys}`,
    });
  }

  return orders;
}

await runBars({ onBatch });
