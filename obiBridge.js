/**
 * Node.js Bridge for obi_engine.py (AccurateOBIEngine).
 * Spawns `python3 obi_engine.py`, streams JSON snapshots over stdin,
 * parses JSON lines from stdout, notifies subscribers via onResult(cb),
 * logs stderr diagnostics, and supports graceful shutdown via close().
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SCRIPT_PATH = path.resolve(__dirname, 'obi_engine.py');

export class OBIBridge {
  constructor(options = {}) {
    this.pythonBin = options.pythonBin || process.env.PYTHON_BIN || 'python3';
    this.scriptPath = options.scriptPath || DEFAULT_SCRIPT_PATH;
    this.listeners = new Set();
    this.pending = new Map();
    this.reqSeq = 1;
    this.closed = false;
    this.proc = null;
    this.rl = null;
    this.latestBySymbol = new Map();
    this.spawnCount = 0;
    this.lastError = null;
    if (options.autoStart !== false) {
      this._start();
    }
  }

  _start() {
    if (this.closed || this.proc) return;
    try {
      this.spawnCount += 1;
      const proc = spawn(this.pythonBin, ['-u', this.scriptPath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' }
      });

      this.proc = proc;
      this.rl = readline.createInterface({ input: proc.stdout });

      this.rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let parsed;
        try {
          parsed = JSON.parse(trimmed);
        } catch (err) {
          this.lastError = `Invalid JSON from obi_engine.py: ${err?.message || err}`;
          console.error('[OBIBridge]', this.lastError, trimmed.slice(0, 200));
          return;
        }

        if (parsed && typeof parsed.symbol === 'string') {
          this.latestBySymbol.set(parsed.symbol.toUpperCase(), parsed);
        }

        if (parsed && parsed.reqId !== undefined && this.pending.has(parsed.reqId)) {
          const entry = this.pending.get(parsed.reqId);
          this.pending.delete(parsed.reqId);
          clearTimeout(entry.timer);
          entry.resolve(parsed);
        }

        for (const cb of this.listeners) {
          try {
            cb(parsed);
          } catch (cbErr) {
            console.error('[OBIBridge] onResult listener error:', cbErr?.message || cbErr);
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          this.lastError = text.slice(0, 300);
          console.error('[OBIBridge:stderr]', text);
        }
      });

      proc.on('error', (err) => {
        this.lastError = err?.message || String(err);
        console.error('[OBIBridge] Failed to spawn python3 obi_engine.py:', this.lastError);
      });

      proc.on('exit', (code, signal) => {
        const wasClosed = this.closed;
        if (this.rl) {
          this.rl.close();
          this.rl = null;
        }
        this.proc = null;

        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`obi_engine.py exited (code=${code}, signal=${signal})`));
        }
        this.pending.clear();

        if (!wasClosed && code !== 0) {
          this.lastError = `obi_engine.py exited unexpectedly (code=${code}, signal=${signal})`;
          console.error('[OBIBridge]', this.lastError);
        }
      });
    } catch (err) {
      this.lastError = err?.message || String(err);
      console.error('[OBIBridge] Spawn error:', this.lastError);
    }
  }

  _ensureRunning() {
    if (this.closed) {
      throw new Error('OBIBridge is closed');
    }
    if (!this.proc || this.proc.killed || this.proc.exitCode !== null) {
      this._start();
    }
  }

  /**
   * Registers a callback invoked with every JSON result emitted by obi_engine.py.
   * Returns an unsubscribe function.
   */
  onResult(callback) {
    if (typeof callback !== 'function') {
      throw new TypeError('onResult callback must be a function');
    }
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /**
   * Streams an orderbook snapshot to obi_engine.py over stdin.
   */
  sendSnapshot({
    symbol = 'BTCUSDT',
    bids = [],
    asks = [],
    btcDumpGuard = false,
    spotPerpBasis = 0,
    betaSupport = 0,
    oiSupport = 0,
    ts = Date.now(),
    emaPeriod,
    zThreshold,
    tradeOutcome,
    reqId
  } = {}) {
    this._ensureRunning();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return false;
    }

    const payload = {
      symbol: String(symbol || 'BTCUSDT').toUpperCase(),
      bids: Array.isArray(bids) ? bids.slice(0, 20) : [],
      asks: Array.isArray(asks) ? asks.slice(0, 20) : [],
      btc_dump_guard: Boolean(btcDumpGuard),
      spot_perp_basis: Number.isFinite(Number(spotPerpBasis)) ? Number(spotPerpBasis) : 0,
      beta_support: Number.isFinite(Number(betaSupport)) ? Number(betaSupport) : 0,
      oi_support: Number.isFinite(Number(oiSupport)) ? Number(oiSupport) : 0,
      ts: Number.isFinite(Number(ts)) ? Number(ts) : Date.now()
    };

    if (emaPeriod !== undefined && Number.isFinite(Number(emaPeriod))) {
      payload.ema_period = Number(emaPeriod);
    }
    if (zThreshold !== undefined && Number.isFinite(Number(zThreshold))) {
      payload.z_threshold = Number(zThreshold);
    }
    if (tradeOutcome !== undefined && tradeOutcome !== null) {
      payload.trade_outcome = Number(tradeOutcome);
    }
    if (reqId !== undefined) {
      payload.reqId = reqId;
    }

    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    return true;
  }

  /**
   * Sends a snapshot and awaits the correlated JSON response from obi_engine.py.
   */
  evaluateSnapshot(snapshot, timeoutMs = 4000) {
    this._ensureRunning();
    const reqId = this.reqSeq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`obi_engine.py timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      try {
        const sent = this.sendSnapshot({ ...snapshot, reqId });
        if (!sent) {
          clearTimeout(timer);
          this.pending.delete(reqId);
          reject(new Error('obi_engine.py stdin unavailable'));
        }
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err);
      }
    });
  }

  /**
   * Records a trade outcome (1 for win, 0 for loss) for dynamic weight scaling.
   */
  recordOutcome(symbol, outcome, timeoutMs = 3000) {
    this._ensureRunning();
    const reqId = this.reqSeq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`obi_engine.py outcome timeout after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      try {
        this.proc.stdin.write(
          `${JSON.stringify({
            cmd: 'record_outcome',
            symbol: String(symbol || 'BTCUSDT').toUpperCase(),
            outcome: Number(outcome) >= 0.5 ? 1 : 0,
            reqId
          })}\n`
        );
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err);
      }
    });
  }

  getLatest(symbol = 'BTCUSDT') {
    return this.latestBySymbol.get(String(symbol || 'BTCUSDT').toUpperCase()) || null;
  }

  getStatus() {
    return {
      running: Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null),
      pid: this.proc?.pid ?? null,
      spawnCount: this.spawnCount,
      lastError: this.lastError,
      trackedSymbols: Array.from(this.latestBySymbol.keys())
    };
  }

  close() {
    this.closed = true;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('OBIBridge closed'));
    }
    this.pending.clear();
    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.stdin?.end();
      } catch {
        // Ignore stream close errors
      }
      try {
        p.stdout?.destroy();
        p.stderr?.destroy();
      } catch {
        // Ignore stream destroy errors
      }
      try {
        p.kill('SIGTERM');
        p.unref?.();
      } catch {
        // Ignore kill errors
      }
    }
    this.listeners.clear();
  }
}

export const obiBridge = new OBIBridge({ autoStart: false });
export default obiBridge;
