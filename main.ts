// Dec 14 Sprint: Patient Flow — flow-confirmed momentum bot for the pump.fun replay.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';
await runBot(createStrategy(DEFAULT_PARAMS));
