import http from 'node:http';
import dotenv from 'dotenv';
import { acsbScannerService } from './scannerService';

dotenv.config();

const HEALTH_PORT = Number(process.env.SCANNER_HEALTH_PORT || 3002);

function main() {
  acsbScannerService.start();

  const server = http.createServer((req, res) => {
    if (req.url === '/healthz' || req.url === '/status') {
      const snapshot = acsbScannerService.getStatusSnapshot();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          {
            ok: snapshot.running,
            uptimeLabel: snapshot.uptimeLabel,
            activeSignals: snapshot.stats.activeSignalsCount,
            scanCycles: snapshot.stats.scanCycles,
            totalPairsScanned: snapshot.stats.totalPairsScanned,
            errorCount: snapshot.stats.errorCount,
            lastScanAt: snapshot.stats.lastScanAt
          },
          null,
          2
        )
      );
      return;
    }

    if (req.url === '/performance') {
      const perf = acsbScannerService.getPerformanceSummary();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(perf, null, 2));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  server.listen(HEALTH_PORT, '0.0.0.0', () => {
    console.log(`[ScannerMain] 24/7 Standalone Scanner health server listening on port ${HEALTH_PORT}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ScannerMain] Received ${signal}, sending final heartbeat and shutting down cleanly...`);
    const forceTimer = setTimeout(() => process.exit(0), 8_500);
    forceTimer.unref();
    void acsbScannerService
      .shutdown(signal)
      .catch(() => {})
      .finally(() => {
        server.close(() => {
          clearTimeout(forceTimer);
          process.exit(0);
        });
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
