/**
 * Unified Entrypoint Redirect -> bot_worker.js (TRIAD_V2)
 *
 * Legacy v1 bot.js (85% threshold / 99 base score / no DeltaRiver, Bookmap, or CoinGlass)
 * has been retired so no script or cron job can accidentally emit outdated signals.
 */
console.log('[ACSB] bot.js is retired; redirecting to unified bot_worker.js (TRIAD_V2: DR+BM+CG)...');
await import('./bot_worker.js');
