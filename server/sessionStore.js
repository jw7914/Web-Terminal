import { MongoClient } from 'mongodb';

export const DEFAULT_MONGODB_URI = 'mongodb://127.0.0.1:27017';
export const DEFAULT_MONGODB_DB = 'web_terminal';
export const DEFAULT_SESSIONS_COLLECTION = 'sessions';

export function isMongoDisabled(uri) {
  if (uri === null || uri === undefined) return true;
  const trimmed = String(uri).trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  return lower === 'false' || lower === 'none' || lower === 'off' || lower === 'disabled';
}

export class MongoSessionStore {
  constructor({
    uri = DEFAULT_MONGODB_URI,
    dbName = DEFAULT_MONGODB_DB,
    collectionName = DEFAULT_SESSIONS_COLLECTION,
    serverSelectionTimeoutMS = 5000,
  } = {}) {
    this.uri = String(uri).trim();
    this.dbName = String(dbName || DEFAULT_MONGODB_DB).trim() || DEFAULT_MONGODB_DB;
    this.collectionName = collectionName;
    this.serverSelectionTimeoutMS = serverSelectionTimeoutMS;
    this.client = null;
    this.db = null;
    this.collection = null;
    this.connected = false;
    this.lastError = null;
  }

  getStatus() {
    return {
      enabled: true,
      engine: 'mongodb',
      connected: this.connected,
      db: this.dbName,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async connect() {
    if (this.connected && this.collection) return true;
    const client = new MongoClient(this.uri, {
      serverSelectionTimeoutMS: this.serverSelectionTimeoutMS,
      connectTimeoutMS: this.serverSelectionTimeoutMS,
    });
    try {
      await client.connect();
      const db = client.db(this.dbName);
      await db.command({ ping: 1 });
      const collection = db.collection(this.collectionName);
      await collection.createIndex({ order: 1, createdAt: 1 });
      await collection.createIndex({ ownerId: 1, order: 1, createdAt: 1 });

      this.client = client;
      this.db = db;
      this.collection = collection;
      this.connected = true;
      this.lastError = null;
      return true;
    } catch (err) {
      this.lastError = err?.message || String(err);
      this.connected = false;
      this.client = null;
      this.db = null;
      this.collection = null;
      try {
        await client.close();
      } catch {
        // ignore close error on failed connect
      }
      throw err;
    }
  }

  async loadAll() {
    if (!this.connected || !this.collection) return [];
    const docs = await this.collection
      .find({})
      .sort({ order: 1, createdAt: 1 })
      .toArray();
    return docs.map((doc) => ({
      id: String(doc._id),
      ownerId: typeof doc.ownerId === 'string' && doc.ownerId ? doc.ownerId : 'admin',
      sandboxUser: typeof doc.sandboxUser === 'string' && doc.sandboxUser ? doc.sandboxUser : null,
      name: doc.name,
      shell: doc.shell,
      cwd: doc.cwd,
      pid: doc.pid ?? null,
      cols: doc.cols,
      rows: doc.rows,
      createdAt: doc.createdAt,
      lastActivityAt: doc.lastActivityAt,
      status: doc.status === 'exited' ? 'exited' : 'running',
      exitCode: typeof doc.exitCode === 'number' ? doc.exitCode : null,
      signal: doc.signal ?? null,
      tmuxSession: doc.tmuxSession ?? null,
      scrollback: typeof doc.scrollback === 'string' ? doc.scrollback : '',
      order: typeof doc.order === 'number' ? doc.order : 0,
    }));
  }

  async saveSession(doc) {
    if (!this.connected || !this.collection || !doc?.id) return;
    const payload = {
      ownerId: doc.ownerId || 'admin',
      sandboxUser: doc.sandboxUser ?? null,
      name: doc.name,
      shell: doc.shell,
      cwd: doc.cwd,
      pid: doc.pid ?? null,
      cols: doc.cols,
      rows: doc.rows,
      createdAt: doc.createdAt,
      lastActivityAt: doc.lastActivityAt,
      status: doc.status,
      exitCode: doc.exitCode ?? null,
      signal: doc.signal ?? null,
      tmuxSession: doc.tmuxSession ?? null,
      scrollback: typeof doc.scrollback === 'string' ? doc.scrollback : '',
      order: typeof doc.order === 'number' ? doc.order : 0,
      updatedAt: new Date(),
    };
    await this.collection.updateOne(
      { _id: doc.id },
      { $set: payload },
      { upsert: true }
    );
  }

  async updateFields(id, fields) {
    if (!this.connected || !this.collection || !id) return;
    await this.collection.updateOne(
      { _id: id },
      { $set: { ...fields, updatedAt: new Date() } }
    );
  }

  async updateOrder(orderedIds) {
    if (!this.connected || !this.collection || !Array.isArray(orderedIds) || orderedIds.length === 0) {
      return;
    }
    const now = new Date();
    const ops = orderedIds.map((id, idx) => ({
      updateOne: {
        filter: { _id: id },
        update: { $set: { order: idx, updatedAt: now } },
      },
    }));
    await this.collection.bulkWrite(ops, { ordered: false });
  }

  async deleteSession(id) {
    if (!this.connected || !this.collection || !id) return;
    await this.collection.deleteOne({ _id: id });
  }

  async deleteByOwner(ownerId) {
    if (!this.connected || !this.collection || !ownerId) return;
    await this.collection.deleteMany({ ownerId });
  }

  async close() {
    this.connected = false;
    this.collection = null;
    this.db = null;
    const client = this.client;
    this.client = null;
    if (client) {
      try {
        await client.close();
      } catch {
        // ignore close error
      }
    }
  }
}
