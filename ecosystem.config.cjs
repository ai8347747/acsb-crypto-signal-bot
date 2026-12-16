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
        PYTHON_WORKER_PORT: 8000,
        PYTHON_FASTAPI_URL: process.env.PYTHON_FASTAPI_URL || 'https://acsb-crypto-signal-bot.onrender.com'
      },
      error_file: './logs/web-err.log',
      out_file: './logs/web-out.log',
      merge_logs: true,
      time: true
    },
    {
      name: 'acsb-hybrid-engine',
      script: 'node',
      args: 'engine.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      restart_delay: 4000,
      exp_backoff_restart_delay: 500,
      env: {
        NODE_ENV: 'production',
        PYTHON_FASTAPI_URL: process.env.PYTHON_FASTAPI_URL || 'https://acsb-crypto-signal-bot.onrender.com'
      },
      error_file: './logs/engine-err.log',
      out_file: './logs/engine-out.log',
      merge_logs: true,
      time: true
    },
    {
      name: 'acsb-python-fastapi',
      script: 'uvicorn',
      args: 'python_worker.main:app --host 0.0.0.0 --port 8000',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '768M',
      restart_delay: 4000,
      exp_backoff_restart_delay: 500,
      env: {
        PYTHONUNBUFFERED: '1',
        PYTHON_WORKER_PORT: 8000
      },
      error_file: './logs/python-worker-err.log',
      out_file: './logs/python-worker-out.log',
      merge_logs: true,
      time: true
    }
  ]
};
