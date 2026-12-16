import http from 'node:http';
import dotenv from 'dotenv';
import {
  evaluateMasterConfluence,
  evaluateBayesianAutoTuning,
  toDashboardCardJson,
  type DashboardIndicatorCardSchema
} from '../src/engine/unifiedConfluence';
import { FuturesWebSocketPipeline, type WorkerTimeframe } from './wsPipeline';
import {
  ConfluenceStateStore,
  type PersistedConfluenceState,
  type TrackedTradeRecord
} from './stateStore';

dotenv.config();

const WATCH_SYMBOLS = (
  process.env.WORKER_SYMBOLS ||
  'BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,DOGEUSDT,ADAUSDT,SUIUSDT,AVAXUSDT,LINKUSDT'
)
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

const WORKER_HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT || 3001);

async function main() {
  const store = new ConfluenceStateStore();
  const state: PersistedConfluenceState = await store.loadState();
  const killSwitchUntilMap = new Map<string, number>();
  const closedCandleCounters = new Map<string, number>();
  let wsStatus: string = 'CONNECTING';

  const pipeline = new FuturesWebSocketPipeline(WATCH_SYMBOLS, {
    onStatusChange: (provider) => {
      wsStatus = provider;
      console.log(`[Worker] Stream provider status -> ${provider}`);
    },

    onPriceTick: async (symbol, price) => {
      let mutated = false;
      const now = Date.now();
      const remaining: TrackedTradeRecord[] = [];

      for (const trade of state.activeTrades) {
        if (trade.symbol !== symbol) {
          remaining.push(trade);
          continue;
        }

        const isLong = trade.direction === 'LONG';
        const hitSl = isLong ? price <= trade.stopLoss : price >= trade.stopLoss;
        const hitTp2 = isLong ? price >= trade.tp2 : price <= trade.tp2;
        const hitTp1 = isLong ? price >= trade.tp1 : price <= trade.tp1;

        if (hitSl) {
          mutated = true;
          const closed: TrackedTradeRecord = {
            ...trade,
            status: 'SL',
            closedAt: now,
            pnlR: -1.0,
            rootCauseTag:
              killSwitchUntilMap.get(symbol) && killSwitchUntilMap.get(symbol)! > now
                ? 'BTC Sudden Volatility Spike / Liquidity Hunt'
                : 'Against 4H Higher-Timeframe Trend'
          };
          state.closedTrades.unshift(closed);
          state.failedSignalsLog.unshift({
            id: closed.id,
            pair: closed.pair,
            timeframe: closed.timeframe,
            direction: closed.direction,
            entryPrice: closed.entryPrice,
            stopLossPrice: closed.stopLoss,
            rootCauseTag: closed.rootCauseTag!,
            timestamp: now
          });
          state.failedSignalsLog = state.failedSignalsLog.slice(0, 50);
          state.allTimeStats.losses += 1;
        } else if (hitTp2) {
          mutated = true;
          const closed: TrackedTradeRecord = {
            ...trade,
            status: 'TP2',
            closedAt: now,
            pnlR: 2.33
          };
          state.closedTrades.unshift(closed);
          state.allTimeStats.wins += 1;
        } else {
          if (hitTp1 && trade.status === 'RUN') {
            trade.status = 'TP1';
            trade.tp1HitAt = now;
            mutated = true;
          }
          remaining.push(trade);
        }
      }

      if (mutated) {
        state.activeTrades = remaining;
        state.closedTrades = state.closedTrades.slice(0, 200);
        const total = state.allTimeStats.wins + state.allTimeStats.losses;
        state.allTimeStats.totalClosed = total;
        state.allTimeStats.winRatePct =
          total > 0 ? Number(((state.allTimeStats.wins / total) * 100).toFixed(1)) : 0;
        await store.saveState(state);
      }
    },

    onCandleClosed: async (symbol: string, tf: WorkerTimeframe, bars) => {
      // Evaluate Master Confluence primarily on 15m close with 1H & 4H MTF gates
      if (tf !== '15m') return;

      const bars1h = pipeline.buffer.get(symbol, '1h');
      const bars4h = pipeline.buffer.get(symbol, '4h');
      const existingKill = killSwitchUntilMap.get(symbol) || null;

      const result = evaluateMasterConfluence({
        symbol,
        timeframe: '15m',
        barsPrimary: bars,
        bars1h,
        bars4h,
        existingKillSwitchUntilMs: existingKill
      });

      if (result.riskLevels.killSwitchTriggered && result.riskLevels.killSwitchUntilMs) {
        killSwitchUntilMap.set(symbol, result.riskLevels.killSwitchUntilMs);
      }

      // Bayesian rolling 100-candle auto-tuning loop every 50 closed candles
      const nextCount = (closedCandleCounters.get(symbol) || 0) + 1;
      closedCandleCounters.set(symbol, nextCount);

      if (nextCount === 1 || nextCount % 50 === 0) {
        const schemas: DashboardIndicatorCardSchema[] = result.clusters.map((cluster) => {
          const bayes = evaluateBayesianAutoTuning({
            indicatorId: cluster.clusterId,
            indicatorName: cluster.label,
            cluster: cluster.clusterId,
            bars,
            priorWins: 18,
            priorLosses: 6
          });
          return toDashboardCardJson({
            id: cluster.clusterId,
            name: cluster.label,
            cluster: cluster.clusterId,
            weight: Math.round(cluster.appliedWeight * 100),
            voteInfluenceMultiplier: bayes.voteInfluenceMultiplier,
            liveSignalState: cluster.muted
              ? 'PAUSED'
              : cluster.normalizedMean >= 0.2
              ? 'BULLISH'
              : cluster.normalizedMean <= -0.2
              ? 'BEARISH'
              : 'NEUTRAL',
            confidencePercent: Math.round(Math.abs(cluster.normalizedMean) * 100),
            aiOptimalStatus: cluster.muted ? 'Muted' : bayes.aiOptimalStatus,
            autoTuningNote: bayes.autoTuningNote,
            todayPerformance: {
              totalSignals: state.activeTrades.length + state.closedTrades.slice(0, 12).length,
              epHit: state.activeTrades.length,
              tp1Hit: state.activeTrades.filter((t) => t.status === 'TP1').length,
              slHit: state.failedSignalsLog.slice(0, 5).length,
              running: state.activeTrades.filter((t) => t.status === 'RUN').length,
              winRatePct: state.allTimeStats.totalClosed > 0 ? state.allTimeStats.winRatePct : null
            },
            allTimeWinRate: {
              winRatePct: bayes.bayesianWinRatePct,
              wins: state.allTimeStats.wins,
              losses: state.allTimeStats.losses,
              totalClosed: state.allTimeStats.totalClosed
            },
            failedSignalsLog: state.failedSignalsLog.slice(0, 5)
          });
        });
        state.cardSchemas = schemas;
      }

      await store.saveLatestSnapshot(result);

      // Emit STRONG BUY / STRONG SELL only if score passes +/-75, MTF Gate, CVD filter, & Kill-Switch
      const hasOpenOnSymbol = state.activeTrades.some((t) => t.symbol === symbol);
      if (
        !hasOpenOnSymbol &&
        (result.action === 'STRONG BUY' || result.action === 'STRONG SELL')
      ) {
        const direction = result.action === 'STRONG BUY' ? 'LONG' : 'SHORT';
        const newTrade: TrackedTradeRecord = {
          id: `mce-${symbol}-${Date.now()}`,
          symbol,
          pair: symbol.replace('USDT', '/USDT'),
          direction,
          timeframe: '15m',
          entryPrice: result.riskLevels.entryPrice,
          stopLoss: result.riskLevels.stopLoss,
          tp1: result.riskLevels.tp1,
          tp2: result.riskLevels.tp2,
          atr14: result.riskLevels.atr14,
          masterScore: result.masterScore,
          confidencePercent: result.confidencePercent,
          confluenceReasons: result.confluenceReasons,
          status: 'RUN',
          createdAt: Date.now()
        };
        state.activeTrades.unshift(newTrade);
        await store.saveState(state);
        await store.sendTelegramAlert(newTrade);
        console.log(
          `[Signal] ${result.action} ${symbol} | Score ${result.masterScore} | Latency ${result.computeLatencyMs}ms`
        );
      }
    }
  });

  await pipeline.start();

  // Silent hourly health-check heartbeat
  setInterval(async () => {
    await store.sendTelegramHeartbeat({
      pairsMonitored: WATCH_SYMBOLS.length,
      activeTrades: state.activeTrades.length,
      winRatePct: state.allTimeStats.winRatePct,
      wsProvider: wsStatus
    });
  }, 60 * 60 * 1000);

  // Lightweight HTTP health endpoint for Docker/PM2 monitoring
  const server = http.createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          wsStatus,
          pairs: WATCH_SYMBOLS.length,
          activeTrades: state.activeTrades.length,
          allTimeStats: state.allTimeStats,
          uptimeSec: Math.round(process.uptime())
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(WORKER_HEALTH_PORT, '0.0.0.0', () => {
    console.log(`[Worker] Health probe listening on :${WORKER_HEALTH_PORT}/healthz`);
  });

  const shutdown = () => {
    console.log('[Worker] Graceful shutdown...');
    pipeline.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[Worker] Fatal startup error:', err);
  process.exit(1);
});
