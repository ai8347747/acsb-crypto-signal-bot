module.exports = {
  apps: [
    {
      name: 'acsb-confluence-worker',
      script: 'npx',
      args: 'tsx worker/index.ts',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 4000,
      exp_backoff_restart_delay: 500,
      env: {
        NODE_ENV: 'production',
        WORKER_HEALTH_PORT: 3001
      },
      error_file: './logs/worker-err.log',
      out_file: './logs/worker-out.log',
      merge_logs: true,
      time: true
    }
  ]
};
