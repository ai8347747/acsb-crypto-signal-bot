import http from 'node:http';
import dotenv from 'dotenv';
import {
  evaluateMasterConfluence,
  evaluateBayesianAutoTuning,
  toDashboardCardJson,
  type DashboardIndicatorCardSchema
} from '../src/engine/unifiedConfluence';
import {
  runMultiAgentPipeline,
  diagnoseSlFailureAndTune,
  type MultiAgentPipelineResult
} from '../src/engine/multiAgentEngine';
import { fetchInstitutionalPublicFeeds } from './publicFeeds';
import {
  FuturesWebSocketPipeline,
  TOP_50_FUTURES_PAIRS,
  type WorkerTimeframe
} from './wsPipeline';
import {
  ConfluenceStateStore,
  type PersistedConfluenceState,
  type TrackedTradeRecord
} from './stateStore';

dotenv.config();

const WATCH_SYMBOLS = process.env.WORKER_SYMBOLS
  ? process.env.WORKER_SYMBOLS.split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
  : TOP_50_FUTURES_PAIRS;

const WORKER_HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT || 3001);

async function main() {
  const store = new ConfluenceStateStore();
  const state: PersistedConfluenceState = await store.loadState();
  const killSwitchUntilMap = new Map<string, number>();
  const latestMultiAgentMap = new Map<string, MultiAgentPipelineResult>();
  const closedCandleCounters = new Map<string, number>();
  let wsStatus: string = 'CONNECTING';

  const pipeline = new FuturesWebSocketPipeline(WATCH_SYMBOLS, {
    onStatusChange: (provider) => {
      wsStatus = provider;
      console.log(`[Worker] Stream provider status -> ${provider} (${WATCH_SYMBOLS.length} pairs)`);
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
          // Agent 3: Root-Cause Post-Mortem & Rolling Vote Weight Tuner
          const diagnosis = diagnoseSlFailureAndTune({
            direction: trade.direction,
            entryPrice: trade.entryPrice,
            stopLoss: trade.stopLoss,
            openedAt: trade.createdAt,
            closedAt: now,
            currentWeights: state.voteWeights,
            latestPipeline: latestMultiAgentMap.get(symbol) || null
          });
          state.voteWeights = diagnosis.updatedVoteWeights;

          const closed: TrackedTradeRecord = {
            ...trade,
            status: 'SL',
            closedAt: now,
            pnlR: -1.0,
            rootCauseTag: diagnosis.rootCauseTag,
            diagnosticNote: diagnosis.diagnosticNote
          };
          state.closedTrades.unshift(closed);
          state.failedSignalsLog.unshift({
            id: closed.id,
            pair: closed.pair,
            timeframe: closed.timeframe,
            direction: closed.direction,
            entryPrice: closed.entryPrice,
            stopLossPrice: closed.stopLoss,
            rootCauseTag: diagnosis.rootCauseTag,
            diagnosticNote: diagnosis.diagnosticNote,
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
      // Evaluate 4-Agent & Unified Master Confluence on 15m close with 1H & 4H MTF gates
      if (tf !== '15m') return;

      const bars1h = pipeline.buffer.get(symbol, '1h');
      const bars4h = pipeline.buffer.get(symbol, '4h');
      const existingKill = killSwitchUntilMap.get(symbol) || null;

      // Keyless TTL-cached derivatives & sentiment feeds (Binance Futures OI/Funding, Deribit IV, F&G)
      const publicFeeds = await fetchInstitutionalPublicFeeds(symbol);

      const multiAgent = runMultiAgentPipeline({
        symbol,
        timeframe: '15m',
        barsPrimary: bars,
        bars1h,
        bars4h,
        publicFeeds,
        voteWeights: state.voteWeights,
        existingKillSwitchUntilMs: existingKill
      });
      latestMultiAgentMap.set(symbol, multiAgent);

      const legacyResult = evaluateMasterConfluence({
        symbol,
        timeframe: '15m',
        barsPrimary: bars,
        bars1h,
        bars4h,
        existingKillSwitchUntilMs: existingKill
      });

      if (
        multiAgent.agent4Execution.killSwitchTriggered &&
        multiAgent.agent4Execution.killSwitchUntilMs
      ) {
        killSwitchUntilMap.set(symbol, multiAgent.agent4Execution.killSwitchUntilMs);
      }

      // Rolling 100-candle Vote Weight calibration every 50 closed candles
      const nextCount = (closedCandleCounters.get(symbol) || 0) + 1;
      closedCandleCounters.set(symbol, nextCount);

      if (nextCount === 1 || nextCount % 50 === 0) {
        const schemas: DashboardIndicatorCardSchema[] = multiAgent.clusters.map((cluster) => {
          const bayes = evaluateBayesianAutoTuning({
            indicatorId: cluster.clusterId,
            indicatorName: cluster.label,
            cluster: cluster.clusterId === 'smc' ? 'smc' : cluster.clusterId === 'orderflow' ? 'orderflow' : 'trend',
            bars,
            priorWins: 18,
            priorLosses: 6
          });
          return toDashboardCardJson({
            id: cluster.clusterId,
            name: cluster.label,
            cluster: cluster.clusterId === 'smc' ? 'smc' : cluster.clusterId === 'orderflow' ? 'orderflow' : 'trend',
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

      await store.saveLatestSnapshot(legacyResult, multiAgent);

      // Agent 4 Gate: Emit signal only if Confidence >= 75%, Agent 2 approved, and Kill-Switch clear
      const hasOpenOnSymbol = state.activeTrades.some((t) => t.symbol === symbol);
      if (!hasOpenOnSymbol && multiAgent.agent4Execution.executeSignal) {
        const direction = multiAgent.agent4Execution.direction === 'SHORT' ? 'SHORT' : 'LONG';
        const reasons = multiAgent.clusters
          .filter((c) => !c.muted && Math.abs(c.normalizedMean) >= 0.15)
          .map(
            (c) =>
              `${c.label} (${Math.round(c.appliedWeight * 100)}% wt): ${
                c.normalizedMean >= 0 ? '+' : ''
              }${(c.normalizedMean * 100).toFixed(0)}%`
          );

        const newTrade: TrackedTradeRecord = {
          id: `ma-${symbol}-${Date.now()}`,
          symbol,
          pair: symbol.replace('USDT', '/USDT'),
          direction,
          timeframe: '15m',
          entryPrice: multiAgent.agent4Execution.entryPrice,
          stopLoss: multiAgent.agent4Execution.stopLoss,
          tp1: multiAgent.agent4Execution.tp1,
          tp2: multiAgent.agent4Execution.tp2,
          atr14: multiAgent.agent4Execution.atr14,
          masterScore: multiAgent.agent2Gatekeeper.confluenceScore,
          confidencePercent: multiAgent.agent2Gatekeeper.confidencePercent,
          confluenceReasons: reasons,
          riskPct: multiAgent.agent4Execution.finalRiskPct,
          regime: multiAgent.agent1Regime.regime,
          oiRegime: multiAgent.agent2Gatekeeper.oiMatrix.regime,
          fundingZScore: multiAgent.agent2Gatekeeper.fundingTrap.zScore,
          avwapSummary: multiAgent.agent2Gatekeeper.anchoredVwap.bias,
          status: 'RUN',
          createdAt: Date.now()
        };
        state.activeTrades.unshift(newTrade);
        await store.saveState(state);
        await store.sendTelegramAlert(newTrade);
        console.log(
          `[Multi-Agent Signal] ${direction} ${symbol} | Score ${newTrade.masterScore} | Risk ${newTrade.riskPct}% | Latency ${multiAgent.computeLatencyMs}ms`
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
