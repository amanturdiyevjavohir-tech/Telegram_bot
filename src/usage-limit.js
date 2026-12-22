import { DatabaseSync } from 'node:sqlite';

export function createUsageStore(databasePath = './bot.sqlite') {
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS usage (
      user_id TEXT NOT NULL,
      day TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, day)
    )
  `);

  const getDay = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tashkent',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const get = db.prepare('SELECT count FROM usage WHERE user_id = ? AND day = ?');
  const upsert = db.prepare(`
    INSERT INTO usage (user_id, day, count) VALUES (?, ?, 1)
    ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1
  `);

  const listUsage = db.prepare(`
    SELECT user_id, day, count
    FROM usage
    WHERE count > 0
    ORDER BY day DESC, count DESC
  `);

  return {
    check(userId, limit) {
      const count = Number(get.get(String(userId), getDay())?.count ?? 0);
      return { allowed: count < limit, used: count, remaining: Math.max(limit - count, 0) };
    },
    increment(userId) {
      upsert.run(String(userId), getDay());
    },
    listUsage(limit = 100) {
      return listUsage.all().slice(0, limit);
    },
    close() {
      db.close();
    }
  };
}
