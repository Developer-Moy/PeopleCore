import mongoose from 'mongoose';

let memReplSet: { getUri: () => string; stop: () => Promise<unknown> } | null = null;

/**
 * Connects to MONGO_URI when set. In development (when MONGO_URI is empty),
 * starts an embedded MongoMemoryReplSet so transactions work out of the box.
 */
export async function connectDB(): Promise<void> {
  mongoose.set('strictQuery', true);
  let uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('MONGO_URI is required in production');
    }
    const { MongoMemoryReplSet } = await import('mongodb-memory-server');
    const repl = await MongoMemoryReplSet.create({ replSet: { count: 1, name: 'rs0' } });
    memReplSet = repl;
    uri = repl.getUri();
    console.log('[db] started embedded MongoDB replica set');
  }
  await mongoose.connect(uri);
  console.log('[db] connected');
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
  if (memReplSet) {
    await memReplSet.stop();
    memReplSet = null;
  }
}
