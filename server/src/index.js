import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';
import { createPool, migrate } from './db.js';

const database = process.env.DATABASE_URL;
const secret = process.env.JWT_SECRET || (process.env.GENERATE_JWT_SECRET === '1' ? randomBytes(32).toString('hex') : '');
const port = Number(process.env.PORT ?? 3000);
if (!database || Buffer.byteLength(secret) < 32) throw new Error('DATABASE_URL ve en az 32 baytlık JWT_SECRET gerekli.');

const pool = createPool(database);
await migrate(pool);
const origins = (process.env.APP_ORIGIN ?? `http://localhost:${port}`).split(',').map((origin) => origin.trim()).filter(Boolean);
const app = createApp({ pool, secret, origins });
app.server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`Sohbet hazır · http://localhost:${port}`));

async function stop() {
  try {
    await app.close();
    await pool.end();
  } catch {
    process.exitCode = 1;
  }
}

process.once('SIGTERM', stop);
process.once('SIGINT', stop);
