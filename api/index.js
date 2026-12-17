// Vercel serverless entry. One app instance per warm function; the pool is
// kept small (DB_POOL_MAX) because many instances may run at once.
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { createPool } from '../src/db/pool.js';
import { createStore } from '../src/db/store.js';

const config = loadConfig();
const app = createApp({ config, store: createStore(createPool(config)) });

export default app;
