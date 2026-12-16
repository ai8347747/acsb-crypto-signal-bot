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
        PYTHON_WORKER_PORT: 3002
      },
      error_file: './logs/web-err.log',
      out_file: './logs/web-out.log',
      merge_logs: true,
      time: true
    },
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
    },
    {
      name: 'acsb-python-quant-worker',
      script: 'python3',
      args: 'python_worker/main.py',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 4000,
      exp_backoff_restart_delay: 500,
      env: {
        PYTHONUNBUFFERED: '1',
        PYTHON_WORKER_PORT: 3002
      },
      error_file: './logs/python-worker-err.log',
      out_file: './logs/python-worker-out.log',
      merge_logs: true,
      time: true
    }
  ]
};
