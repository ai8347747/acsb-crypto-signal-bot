module.exports = {
  apps: [
    {
      name: 'acsb-web-server',
      script: 'npx',
      args: 'tsx server.ts',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 3000,
      exp_backoff_restart_delay: 500,
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        ENABLE_EMBEDDED_SCANNER: 'false'
      },
      error_file: './logs/web-err.log',
      out_file: './logs/web-out.log',
      merge_logs: true,
      time: true
    },
    {
      name: 'acsb-24-7-scanner',
      script: 'npx',
      args: 'tsx worker/scannerMain.ts',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 4000,
      exp_backoff_restart_delay: 500,
      env: {
        NODE_ENV: 'production',
        SCANNER_HEALTH_PORT: 3002,
        ENTRY_TIMEFRAME: process.env.ENTRY_TIMEFRAME || '15m',
        SCAN_INTERVAL_MS: process.env.SCAN_INTERVAL_MS || '60000',
        MAX_ACTIVE_SIGNALS: process.env.MAX_ACTIVE_SIGNALS || '0',
        MIN_CONFLUENCE_SCORE: process.env.MIN_CONFLUENCE_SCORE || '80',
        MIN_ADX: process.env.MIN_ADX || '25',
        HTF_ALIGNMENT_MODE: process.env.HTF_ALIGNMENT_MODE || 'STRICT',
        HEARTBEAT_INTERVAL_HOURS: process.env.HEARTBEAT_INTERVAL_HOURS || '5',
        ROUND_TRIP_FEE_PCT: process.env.ROUND_TRIP_FEE_PCT || '0.1'
      },
      error_file: './logs/scanner-err.log',
      out_file: './logs/scanner-out.log',
      merge_logs: true,
      time: true
    }
  ]
};
