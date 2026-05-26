// =============================================================================
// relayz — configuration PM2
// =============================================================================
// out_file: /dev/null  → PM2 n'écrit AUCUN stdout sur disque.
//                        Winston (src/utils/logger.js) est le seul logger
//                        persistant, avec redaction PII automatique.
// error_file:           → ne contient que la stderr critique (crashes Node
//                        avant que Winston ne soit initialisé). Pas de PII
//                        attendue ici, mais rotation logrotate quand même.
// =============================================================================

module.exports = {
  apps: [
    {
      name: 'relayz',
      script: './index.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,

      // Redémarrage et résilience.
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5_000,
      kill_timeout: 10_000,
      wait_ready: false,

      // Garde-fou mémoire — un leak Baileys redémarre proprement.
      max_memory_restart: '512M',

      // ---------------------------------------------------------------------
      // LOGS — règle stricte : aucun stdout sur disque côté PM2.
      // ---------------------------------------------------------------------
      out_file: '/dev/null',
      error_file: '/var/log/relayz/pm2-error.log',
      merge_logs: true,
      time: false,

      // Environnement par défaut (prod). Surchargeable via --env staging.
      env: {
        NODE_ENV: 'production',
        LOG_LEVEL: 'info',
        LOG_DIR: '/var/log/relayz',
      },

      env_staging: {
        NODE_ENV: 'staging',
        LOG_LEVEL: 'debug',
        LOG_DIR: '/var/log/relayz',
      },
    },
  ],
};
