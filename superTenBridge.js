/**
 * Node.js ESM Bridge for super_ten_engine.py (SuperTenEngine).
 * Lazy-spawns `python3 -u super_ten_engine.py`, streams JSONL payloads over stdin,
 * parses stdout responses, notifies listeners via onResult(cb), logs stderr,
 * and supports immediate clean shutdown via close().
 */
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SCRIPT_PATH = path.resolve(__dirname, 'super_ten_engine.py');

export class SuperTenBridge {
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
    if (options.autoStart === true) {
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
          this.lastError = `Invalid JSON from super_ten_engine.py: ${err?.message || err}`;
          console.error('[SuperTenBridge]', this.lastError, trimmed.slice(0, 200));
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
            console.error('[SuperTenBridge] listener error:', cbErr?.message || cbErr);
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          this.lastError = text.slice(0, 300);
          console.error('[SuperTenBridge:stderr]', text);
        }
      });

      proc.on('error', (err) => {
        this.lastError = err?.message || String(err);
        console.error('[SuperTenBridge] spawn error:', this.lastError);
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
          entry.reject(new Error(`super_ten_engine.py exited (code=${code}, signal=${signal})`));
        }
        this.pending.clear();

        if (!wasClosed && code !== 0) {
          this.lastError = `super_ten_engine.py exited (code=${code}, signal=${signal})`;
          console.error('[SuperTenBridge]', this.lastError);
        }
      });
    } catch (err) {
      this.lastError = err?.message || String(err);
      console.error('[SuperTenBridge] failed to start:', this.lastError);
    }
  }

  _ensureRunning() {
    if (this.closed) {
      throw new Error('SuperTenBridge is closed');
    }
    if (!this.proc || this.proc.killed || this.proc.exitCode !== null) {
      this._start();
    }
  }

  onResult(callback) {
    if (typeof callback !== 'function') {
      throw new TypeError('onResult callback must be a function');
    }
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  sendSnapshot(payload = {}) {
    this._ensureRunning();
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return false;
    }
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    return true;
  }

  evaluateSnapshot(payload = {}, timeoutMs = 5000) {
    this._ensureRunning();
    const reqId = this.reqSeq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`super_ten_engine.py timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        const ok = this.sendSnapshot({ ...payload, reqId });
        if (!ok) {
          clearTimeout(timer);
          this.pending.delete(reqId);
          reject(new Error('super_ten_engine.py stdin unavailable'));
        }
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(reqId);
        reject(err);
      }
    });
  }

  recordOutcome(symbol, indicatorId, outcome, timeoutMs = 3000) {
    this._ensureRunning();
    const reqId = this.reqSeq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`super_ten_engine.py outcome timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(reqId, { resolve, reject, timer });
      try {
        this.proc.stdin.write(
          `${JSON.stringify({
            cmd: 'record_outcome',
            symbol: String(symbol || 'BTCUSDT').toUpperCase(),
            indicator_id: String(indicatorId || 'ml_obi_dom'),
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
      entry.reject(new Error('SuperTenBridge closed'));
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
        // Ignore close error
      }
      try {
        p.stdout?.destroy();
        p.stderr?.destroy();
      } catch {
        // Ignore destroy error
      }
      try {
        p.kill('SIGTERM');
        p.unref?.();
      } catch {
        // Ignore kill error
      }
    }
    this.listeners.clear();
  }
}

export const superTenBridge = new SuperTenBridge({ autoStart: false });
export default superTenBridge;
