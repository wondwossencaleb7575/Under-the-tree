// Long-running server (local development and any Node host).
import { loadConfig, ConfigError } from './config.js';
import { createApp } from './app.js';
import { createPool } from './db/pool.js';
import { createStore } from './db/store.js';
import { log } from './security/logger.js';

let config;
try {
  config = loadConfig();
} catch (err) {
  if (err instanceof ConfigError) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
  throw err;
}

const pool = createPool(config);
const app = createApp({ config, store: createStore(pool) });
const server = app.listen(config.port, () => log('info', { event: 'listening', detail: `port ${config.port}` }));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => pool.end().finally(() => process.exit(0)));
  });
}
