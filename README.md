# btc-race-4h-20261201-1000 — Core-and-Sleeve BTC Scalper

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/jehan771/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/jehan771/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Entry for [btc-race-4h-20261201-1000](https://make.fun/bounty/btc-race-4h-20261201-1000)
("BTC scalp race on 1-minute bars", account @tomselliott). One strategy, the
same behaviour on the dev window and the race window — no timestamp or
dev-vs-race branching, no randomness, no wall clock, no network.

## Strategy

- **Core (85%):** on the first batch (seq 0) buy **$850** of CBBTC in one
  order and hold it to the end of the window. It is never sold — except by
  the safety halt below. If the core buy is rejected, it is retried on the
  next batch.
- **Churn sleeve ($101 per round trip):** buy only on timer bars — bar index
  (0-based from the first batch of the window) divisible by 10 — and only
  while no sleeve position is held and cash >= $101. One $101 buy per timer
  slot.
- **Sleeve exit** (checked every bar after the sleeve fill): sell the whole
  sleeve when the close is >= entry fill price × 1.0050 (**TP +0.50%**), or
  <= entry × 0.9970 (**SL −0.30%**), or **>= 5 bars** have passed since the
  fill bar (hold timeout — sell at any price).
- **Safety halt:** if equity drawdown from its peak reaches **20%**, sell
  every position (core + sleeve) and stop trading for the rest of the window.
- `max_slippage_bps = 300` on every order; at most 2 orders per reply.
  All position tracking comes only from the fills + account each batch
  reports — an order is never assumed filled.

Why a $101 sleeve instead of the $100 minimum notional: a buy's 4 bps fee
leaves a $100 sleeve worth $99.96 at its fill price, and the harness rejects
a sell worth under the $100 minimum notional unless it empties the whole
position (which a sleeve sell never does while the core is held). At $100
the SL and timeout exits could never fill. $101 keeps the sleeve worth
≥ $100 at every exit trigger ($100.66 at the SL, $100.96 at the fill price),
so exits fill at the prices the design names.

## DEV results (dev window only — NOT the final/race result)

Graded locally with the kit's official `grade-local` (`--driver process`,
kit fresh, 1,440 bars, 30 Nov 10:00 UTC → 1 Dec 10:00 UTC), two runs,
identical action logs:

| metric | DEV |
|---|---|
| net PnL | **+$4.15 USDC** |
| trades | 289 (1 core buy + 144 sleeve buys + 144 sleeve sells), 0 rejected |
| max drawdown | 3.72% |
| fees | $12.32 |
| guardrails | met (trades ≥ 20, drawdown ≤ 25%) |
| determinism | action log identical across runs (`L1 regrade reproduced byte for byte`) |

DEV scores decide only whether the entry races; the ranking is decided by
the race window alone.

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, speaks
  `agent-fun/bars-replay/v1` via the vendored SDK shim).
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's
  `sdk/makefun-bars.ts` (excluded from authorship counts).
- `README.md`, `LICENSE` (MIT), `.makefun/owner.json`.
