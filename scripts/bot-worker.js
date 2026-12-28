/**
 * Unified Entrypoint Redirect -> ../bot_worker.js (TRIAD_V2)
 *
 * Legacy scripts/bot-worker.js (ADX>=25 / 99 base score / no DeltaRiver, Bookmap, or CoinGlass)
 * has been retired so no script or external runner can emit outdated signals.
 */
console.log('[ACSB] scripts/bot-worker.js is retired; redirecting to unified bot_worker.js (TRIAD_V2: DR+BM+CG)...');
await import('../bot_worker.js');
