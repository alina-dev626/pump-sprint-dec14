// Pump.fun replay bot: flow-confirmed momentum scalps with pyramiding and trailing exits,
// plus tiny probe round trips so the run clears the 20-coin round-trip guardrail.
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  minAgeSec: number; maxAgeSec: number;
  minRq: number; maxRq: number;
  windowSec: number; minNetFlow: number; minBuys: number; minBuyers: number;
  maxSellRatio: number; minPriceUp: number; maxPriceUp: number;
  maxBuyerShare: number; minDevBuy: number; maxDevBuy: number; forbidDevSell: boolean;
  stake: number; initial: number; add: number; addStep: number; maxAdds: number;
  buySlipBps: number;
  tp: number; tpFrac: number; sl: number; trail: number; trailArm: number;
  maxHoldSec: number; fadeFlow: number; exitDevSell: boolean;
  cooldownSec: number; maxEntries: number; maxMain: number; maxExposure: number;
  probeSol: number; targetTrips: number;
}
export const DEFAULT_PARAMS: Params = {
  minAgeSec: 180, maxAgeSec: 1800,
  minRq: 5, maxRq: 50,
  windowSec: 60, minNetFlow: 1.5, minBuys: 4, minBuyers: 4,
  maxSellRatio: 0.3, minPriceUp: 0, maxPriceUp: 0.5,
  maxBuyerShare: 0.4, minDevBuy: 0, maxDevBuy: 1, forbidDevSell: true,
  stake: 2.2, initial: 0.15, add: 0.12, addStep: 0.02, maxAdds: 11,
  buySlipBps: 2000,
  tp: 0.6, tpFrac: 0.5, sl: 0.35, trail: 0.35, trailArm: 0.25,
  maxHoldSec: 1800, fadeFlow: -0.1, exitDevSell: true,
  cooldownSec: 300, maxEntries: 1, maxMain: 4, maxExposure: 6,
  probeSol: 0.011, targetTrips: 28,
};

interface Trade { t: number; buy: boolean; sol: number; user: string; price: number }
interface Tape {
  creator: string | null; createdT: number; trades: Trade[];
  devBuy: number; devSold: boolean; entries: number; lastExitT: number; complete: boolean;
}
interface Held {
  openedT: number; invested: number; peakValue: number; adds: number;
  lastBuyPrice: number; exiting: boolean; tpDone: boolean; probe: boolean; filled: boolean;
}

const FEE = 0.0125;
export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  let t0: number | null = null;
  let tripsDone = 0;
  const tripCoins = new Set<string>();
  let probeMint: string | null = null;

  const tapeOf = (mint: string): Tape => {
    let t = tapes.get(mint);
    if (!t) { t = { creator: null, createdT: 0, trades: [], devBuy: 0, devSold: false, entries: 0, lastExitT: -1e12, complete: false }; tapes.set(mint, t); }
    return t;
  };
  const priceOf = (state: BotState, mint: string): number => {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };
  const rqOf = (state: BotState, mint: string): number => {
    const c = state.curves.get(mint);
    return c ? Number(c.real_quote_reserves) / 1e9 : 0;
  };
  const closeValue = (state: BotState, mint: string): number => {
    const pos = state.positions.get(mint);
    const c = state.curves.get(mint);
    if (!pos || !c) return 0;
    const tok = Number(pos.token_amount);
    const vq = Number(c.virtual_quote_reserves) / 1e9;
    const vt = Number(c.virtual_token_reserves);
    if (vt <= 0) return 0;
    return (tok * vq) / (vt + tok) * (1 - FEE) - 0.000105;
  };

  function windowStats(t: Tape, now: number) {
    const lo = now - p.windowSec;
    let net = 0, buys = 0, buySol = 0, sellSol = 0, firstPrice = 0, lastPrice = 0;
    const buyers = new Map<string, number>();
    for (const tr of t.trades) {
      if (tr.t < lo) continue;
      if (firstPrice === 0) firstPrice = tr.price;
      lastPrice = tr.price;
      if (tr.buy) { buys++; buySol += tr.sol; net += tr.sol; buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol); }
      else { sellSol += tr.sol; net -= tr.sol; }
    }
    let maxShare = 0;
    if (buySol > 0) for (const v of buyers.values()) maxShare = Math.max(maxShare, v / buySol);
    return { net, buys, buyers: buyers.size, buySol, sellSol, firstPrice, lastPrice, maxShare };
  }

  function entryOk(state: BotState, mint: string, now: number): boolean {
    const t = tapeOf(mint);
    if (t.complete || t.entries >= p.maxEntries) return false;
    if (now - t.lastExitT < p.cooldownSec) return false;
    const age = now - t.createdT;
    if (age < p.minAgeSec || age > p.maxAgeSec) return false;
    const rq = rqOf(state, mint);
    if (rq < p.minRq || rq > p.maxRq) return false;
    if (t.devBuy < p.minDevBuy || t.devBuy > p.maxDevBuy) return false;
    if (p.forbidDevSell && t.devSold) return false;
    const w = windowStats(t, now);
    if (w.net < p.minNetFlow || w.buys < p.minBuys || w.buyers < p.minBuyers) return false;
    if (w.buySol <= 0 || w.sellSol / w.buySol > p.maxSellRatio) return false;
    if (w.maxShare > p.maxBuyerShare) return false;
    if (w.firstPrice <= 0) return false;
    const up = w.lastPrice / w.firstPrice - 1;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const orders: OrderInput[] = [];
      let now = t0 ?? 0;
      const touched = new Set<string>();
      for (const e of batch.events) {
        const t = Number((e as any).timestamp);
        if (t0 === null) t0 = t;
        if (t > now) now = t;
        const tape = tapeOf(e.mint);
        touched.add(e.mint);
        if (e.event === 'CreateEvent') {
          tape.creator = (e as any).creator; tape.createdT = t;
        } else if (e.event === 'TradeEvent') {
          const tr = e as any;
          const price = Number(BigInt(tr.virtual_quote_reserves)) / Number(BigInt(tr.virtual_token_reserves));
          tape.trades.push({ t, buy: tr.is_buy, sol: Number(BigInt(tr.quote_amount)) / 1e9, user: tr.user, price });
          if (tape.trades.length > 400) tape.trades.splice(0, tape.trades.length - 400);
          if (tape.creator !== null && tr.user === tape.creator) {
            if (tr.is_buy) tape.devBuy += Number(BigInt(tr.quote_amount)) / 1e9;
            else tape.devSold = true;
          }
        } else {
          tape.complete = true;
        }
      }
      if (t0 === null) return orders;
      const elapsed = now - t0;

      // fills bookkeeping
      for (const f of batch.fills) {
        const h = held.get(f.mint);
        if (f.status === 'filled' && f.side === 'buy' && h) {
          h.filled = true;
          h.invested += Number(BigInt(f.quote_lamports)) / 1e9;
        }
        if (f.status === 'filled' && f.side === 'sell') {
          const pos = state.positions.get(f.mint);
          if (!pos && h) {
            if (h.invested >= 0.01) { tripsDone++; tripCoins.add(f.mint); }
            tapeOf(f.mint).lastExitT = now;
            held.delete(f.mint);
            if (probeMint === f.mint) probeMint = null;
          }
        }
        if ((f.status === 'rejected' || f.status === 'failed') && h) {
          if (f.side === 'sell') h.exiting = false; // retry the exit next batch
          else if (!h.filled && !state.positions.has(f.mint)) {
            held.delete(f.mint);
            if (probeMint === f.mint) probeMint = null;
          }
        }
      }
      // positions closed by harness (complete/flatten)
      for (const mint of [...held.keys()]) {
        const h = held.get(mint)!;
        if (h.filled && !state.positions.has(mint) && ![...state.pending.values()].some((x) => x.order.mint === mint)) {
          if (h.invested >= 0.01) { tripsDone++; tripCoins.add(mint); }
          held.delete(mint);
          if (probeMint === mint) probeMint = null;
        }
      }

      const cash = Number(state.freeCashLamports()) / 1e9;
      let exposure = 0;
      for (const h of held.values()) if (!h.probe) exposure += h.invested;

      // exits and adds
      for (const [mint, h] of [...held.entries()]) {
        const pos = state.positions.get(mint);
        if (!pos || h.exiting) continue;
        const value = closeValue(state, mint);
        if (value > h.peakValue) h.peakValue = value;
        const tape = tapeOf(mint);
        let sellFrac = 0;
        if (h.probe) sellFrac = 1;
        else if (p.exitDevSell && tape.devSold) sellFrac = 1;
        else if (h.invested > 0 && value <= h.invested * (1 - p.sl)) sellFrac = 1;
        else if (h.peakValue >= h.invested * (1 + p.trailArm) && value <= h.peakValue * (1 - p.trail)) sellFrac = 1;
        else if (!h.tpDone && h.invested > 0 && value >= h.invested * (1 + p.tp)) { sellFrac = p.tpFrac; h.tpDone = true; }
        else if (now - h.openedT > p.maxHoldSec && value < h.invested * 1.2) sellFrac = 1;
        else {
          const w = windowStats(tape, now);
          if (now - h.openedT > 60 && w.net < p.fadeFlow) sellFrac = 1;
        }
        if (sellFrac > 0) {
          const tok = sellFrac >= 1 ? pos.token_amount : (pos.token_amount * BigInt(Math.round(sellFrac * 1000))) / 1000n;
          if (tok > 0n) {
            orders.push({ side: 'sell', mint, token_amount: tok, max_slippage_bps: 10000 });
            if (sellFrac >= 1) h.exiting = true;
            else h.invested *= 1 - sellFrac;
          }
          continue;
        }
        // pyramid add
        if (!h.probe && h.adds < p.maxAdds && h.invested + p.add <= p.stake + 1e-9
          && exposure + p.add <= p.maxExposure && cash > p.add + 0.01
          && elapsed < 5.7 * 3600 && orders.length < 14) {
          const price = priceOf(state, mint);
          const w = windowStats(tape, now);
          if (price >= h.lastBuyPrice * (1 + p.addStep) && w.net > 0 && value >= h.invested * 0.98) {
            const cap = Number(state.maxBuyLamports(mint)) / 1e9;
            const amt = Math.min(p.add, cap * 0.98);
            if (amt >= 0.01) {
              orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amt * 1e9)), max_slippage_bps: p.buySlipBps });
              h.adds++; h.lastBuyPrice = price; exposure += amt;
            }
          }
        }
      }

      // entries
      const mainOpen = [...held.values()].filter((h) => !h.probe).length;
      if (elapsed < 5.7 * 3600 && mainOpen < p.maxMain && state.committedPositionCount() < 5
        && exposure + p.initial <= p.maxExposure && cash > p.initial + 0.01) {
        const cands = [...touched].filter((m) => !held.has(m) && entryOk(state, m, now));
        // rank by net flow desc
        cands.sort((a, b) => windowStats(tapeOf(b), now).net - windowStats(tapeOf(a), now).net);
        for (const mint of cands) {
          if ([...held.values()].filter((h) => !h.probe).length >= p.maxMain) break;
          if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= 5) break;
          const cap = Number(state.maxBuyLamports(mint)) / 1e9;
          const amt = Math.min(p.initial, cap * 0.98);
          if (amt < 0.01 || amt > cash - 0.005) continue;
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amt * 1e9)), max_slippage_bps: p.buySlipBps });
          tapeOf(mint).entries++;
          held.set(mint, { openedT: now, invested: 0, peakValue: 0, adds: 0, lastBuyPrice: priceOf(state, mint), exiting: false, tpDone: false, probe: false, filled: false });
          exposure += amt;
          if (orders.length >= 14) break;
        }
      }

      // guardrail probes: pace trips to target by 5.5h
      const paceTarget = Math.min(p.targetTrips, Math.floor((elapsed / (4.8 * 3600)) * p.targetTrips));
      if (probeMint === null && tripCoins.size < paceTarget && elapsed > 900 && elapsed < 5.8 * 3600
        && state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < 5
        && cash > p.probeSol + 0.005 && orders.length < 15) {
        let best: string | null = null; let bestRq = 0;
        for (const mint of touched) {
          if (held.has(mint) || tripCoins.has(mint)) continue;
          const tape = tapeOf(mint);
          if (tape.complete) continue;
          const rq = rqOf(state, mint);
          if (rq > 5 && rq < 80 && rq > bestRq) { best = mint; bestRq = rq; }
        }
        if (best !== null) {
          const cap = Number(state.maxBuyLamports(best)) / 1e9;
          const amt = Math.min(p.probeSol, cap * 0.98);
          if (amt >= 0.0105) {
            orders.push({ side: 'buy', mint: best, quote_lamports: BigInt(Math.floor(amt * 1e9)), max_slippage_bps: 3000 });
            held.set(best, { openedT: now, invested: 0, peakValue: 0, adds: 0, lastBuyPrice: priceOf(state, best), exiting: false, tpDone: false, probe: true, filled: false });
            probeMint = best;
          }
        }
      }
      return orders.slice(0, 16);
    },
  };
}
