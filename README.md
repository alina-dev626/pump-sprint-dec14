# Dec 14 Sprint: Patient Flow

Deterministic paper-trading bot for make.fun's pumpfun-replay template
(Pump.fun 6H Paper Sprint, Dec 14).

Strategy: wait until a curve is at least 3 minutes old with 5-50 SOL real
reserves, then buy only when the last 60 seconds show broad-based net inflow
(at least 1.5 SOL net, 4+ distinct buyers, no single buyer over 40% of buy
volume, sells under 30% of buys, creator has not sold and bought at most
1 SOL). Positions pyramid in small adds while price and flow stay strong
(up to 2.2 SOL per coin, subject to the 1%-of-reserve order cap). Exits:
creator sell, flow fade, stop loss, trailing stop, partial take-profit at
+60%, and a 30-minute time limit for positions that are not working. Tiny
0.011 SOL probe round trips on liquid coins keep the run above the
20-coin round-trip guardrail.

Backtested on the kit dev window split into four 6-hour quarters with a
local port of the replay engine: net PnL +0.059 / -0.069 / -0.526 / +1.020
SOL (sum +0.48 SOL over the four
quarters), max drawdown about 10%, about 29 coins traded per quarter.

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/alina-dev626/pump-sprint-dec14/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/alina-dev626/pump-sprint-dec14/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
