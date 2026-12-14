import 'dotenv/config';
import app from './app.js';
import { connectDB, disconnectDB } from './config/db.js';
import { startEmailWorker } from './utils/notify.js';
import { startAlertScheduler } from './services/alerts.js';
import User from './models/User.js';
import { seed } from './seed.js';

const port = Number(process.env.PORT) || 5000;
await connectDB();
if (process.env.SEED_ON_START === 'true') {
  if (!(await User.exists({}))) await seed();
}
startEmailWorker();
startAlertScheduler();
const server = app.listen(port, () => console.log(`[api] PeopleCore API listening on http://localhost:${port}`));

const shutdown = async () => {
  server.close();
  await disconnectDB();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
