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

  const shutdown = (signal: string) => {
    console.log(`[ScannerMain] Received ${signal}, shutting down gracefully...`);
    acsbScannerService.stop();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3_000);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main();
