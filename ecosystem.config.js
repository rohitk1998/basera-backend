module.exports = {
  apps: [
    {
      name: 'basera-backend',
      script: './dist/main.js',
      instances: 2,             // Keeps at least 2 workers running for zero-downtime reloads
      exec_mode: 'cluster',     // Enables pm2 reload
      wait_ready: true,         // Waits for NestJS to signal it is ready
      listen_timeout: 10000,    // Gives NestJS 10s to initialize modules/DB connections
    },
  ],
};
