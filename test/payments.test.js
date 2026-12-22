import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { createPaymentStore } from '../src/payments.js';

const databasePath = './test-payments.sqlite';

test('10 va 20 surat paketlari rasm kreditini qo‘shadi', () => {
  const store = createPaymentStore(databasePath);

  const order10 = store.createOrder('order-10', '1001', 10);
  assert.equal(order10.amountTiyin, 800000);
  store.createTransaction('txn-10', store.findOrder('order-10'), 1700000000000, 800000);
  store.performTransaction('txn-10');
  assert.equal(store.getBalance('1001'), 10);
  assert.equal(store.consume('1001', 10), true);
  assert.equal(store.getBalance('1001'), 0);

  const order20 = store.createOrder('order-20', '1002', 20);
  assert.equal(order20.amountTiyin, 1200000);
  store.createTransaction('txn-20', store.findOrder('order-20'), 1700000001000, 1200000);
  store.performTransaction('txn-20');
  assert.equal(store.getBalance('1002'), 20);

  const manualOrder = store.createOrder('manual-10', '1003', 10);
  assert.equal(store.getBalance('1003'), 2);
  store.approveManualOrder(manualOrder.orderId);
  assert.equal(store.getBalance('1003'), 12);
  assert.equal(store.consume('1003', 10), true);
  assert.equal(store.getBalance('1003'), 2);

  store.close();
});

process.on('beforeExit', async () => {
  await rm(databasePath, { force: true });
  await rm(`${databasePath}-shm`, { force: true });
  await rm(`${databasePath}-wal`, { force: true });
});
