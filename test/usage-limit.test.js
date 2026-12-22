import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { createUsageStore } from '../src/usage-limit.js';

const databasePath = './test-usage.sqlite';

test('kunlik limit bitta foydalanuvchi uchun alohida ishlaydi', () => {
  const store = createUsageStore(databasePath);

  assert.equal(store.check('1001', 2).allowed, true);
  store.increment('1001');
  store.increment('1001');

  assert.equal(store.check('1001', 2).allowed, false);
  assert.equal(store.check('1002', 2).allowed, true);

  store.close();
});

process.on('beforeExit', async () => {
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
});
