import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';

export const PHOTO_PACKAGES = {
  10: { photos: 10, amountTiyin: 800000 },
  20: { photos: 20, amountTiyin: 1200000 }
};

export function createPaymentStore(databasePath = './bot.sqlite') {
  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_orders (
      order_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      photos INTEGER NOT NULL,
      amount_tiyin INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payme_transactions (
      transaction_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      state INTEGER NOT NULL,
      amount_tiyin INTEGER NOT NULL,
      reason INTEGER,
      create_time INTEGER NOT NULL,
      perform_time INTEGER,
      cancel_time INTEGER
    );

    CREATE TABLE IF NOT EXISTS photo_credits (
      user_id TEXT PRIMARY KEY,
      balance INTEGER NOT NULL DEFAULT 0
    );
  `);

  const findOrder = db.prepare('SELECT * FROM payment_orders WHERE order_id = ?');
  const listOrders = db.prepare(`
    SELECT order_id, user_id, photos, amount_tiyin, status, created_at
    FROM payment_orders
    ORDER BY created_at DESC
  `);
  const listCredits = db.prepare(`
    SELECT user_id, balance
    FROM photo_credits
    WHERE balance > 0
    ORDER BY balance DESC
  `);
  const findTransaction = db.prepare('SELECT * FROM payme_transactions WHERE transaction_id = ?');
  const updateOrderStatus = db.prepare('UPDATE payment_orders SET status = ? WHERE order_id = ?');

  const createOrder = db.prepare(`
    INSERT INTO payment_orders (order_id, user_id, photos, amount_tiyin, status, created_at)
    VALUES (?, ?, ?, ?, 'pending', ?)
  `);

  const createTransaction = db.prepare(`
    INSERT INTO payme_transactions
      (transaction_id, order_id, user_id, state, amount_tiyin, create_time)
    VALUES (?, ?, ?, 1, ?, ?)
  `);

  const performTransaction = db.prepare(`
    UPDATE payme_transactions
    SET state = 2, perform_time = ?
    WHERE transaction_id = ?
  `);

  const cancelTransaction = db.prepare(`
    UPDATE payme_transactions
    SET state = ?, cancel_time = ?, reason = ?
    WHERE transaction_id = ?
  `);

  const addCredits = db.prepare(`
    INSERT INTO photo_credits (user_id, balance) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET balance = balance + excluded.balance
  `);

  const getCredits = db.prepare('SELECT balance FROM photo_credits WHERE user_id = ?');
  const grantFreeCredits = db.prepare(`
    INSERT INTO photo_credits (user_id, balance) VALUES (?, 2)
    ON CONFLICT(user_id) DO NOTHING
  `);

  const consumeCredits = db.prepare(`
    UPDATE photo_credits
    SET balance = balance - ?
    WHERE user_id = ? AND balance >= ?
  `);

  return {
    createOrder(orderId, userId, photos) {
      const packageData = PHOTO_PACKAGES[photos];
      if (!packageData) throw new Error('Noma\'lum rasm paketi');
      createOrder.run(orderId, String(userId), packageData.photos, packageData.amountTiyin, Date.now());
      return { orderId, ...packageData };
    },

    findOrder(orderId) {
      return findOrder.get(orderId);
    },

    approveManualOrder(orderId) {
      const order = findOrder.get(orderId);
      if (!order) return null;
      if (order.status === 'approved') return order;

      updateOrderStatus.run('approved', orderId);
      addCredits.run(order.user_id, order.photos);
      return findOrder.get(orderId);
    },

    rejectManualOrder(orderId) {
      const order = findOrder.get(orderId);
      if (!order) return null;
      updateOrderStatus.run('rejected', orderId);
      return findOrder.get(orderId);
    },

    findTransaction(transactionId) {
      return findTransaction.get(transactionId);
    },

    createTransaction(transactionId, order, paymeTime, amountTiyin) {
      createTransaction.run(transactionId, order.order_id, order.user_id, amountTiyin, paymeTime);
    },

    performTransaction(transactionId) {
      const transaction = findTransaction.get(transactionId);
      if (!transaction) return null;
      const now = Date.now();

      if (transaction.state === 1) {
        performTransaction.run(now, transactionId);
        addCredits.run(transaction.user_id, transaction.amount_tiyin === 1200000 ? 20 : 10);
        return { state: 2, performTime: now };
      }

      if (transaction.state === 2) {
        return { state: 2, performTime: transaction.perform_time };
      }

      return { state: transaction.state, performTime: transaction.perform_time };
    },

    cancelTransaction(transactionId, reason) {
      const transaction = findTransaction.get(transactionId);
      if (!transaction) return null;
      const now = Date.now();

      if (transaction.state === -1 || transaction.state === -2) {
        return { state: transaction.state, cancelTime: transaction.cancel_time, reason: transaction.reason };
      }

      if (transaction.state === 2) {
        const photos = transaction.amount_tiyin === 1200000 ? 20 : 10;
        addCredits.run(transaction.user_id, -photos);
      }

      const state = transaction.state === 2 ? -2 : -1;
      cancelTransaction.run(state, now, reason, transactionId);
      return { state, cancelTime: now, reason };
    },

    getBalance(userId) {
      grantFreeCredits.run(String(userId));
      return Number(getCredits.get(String(userId))?.balance ?? 0);
    },

    listOrders(limit = 100) {
      return listOrders.all().slice(0, limit);
    },

    listCredits(limit = 100) {
      return listCredits.all().slice(0, limit);
    },

    consume(userId, photos) {
      const result = consumeCredits.run(photos, String(userId), photos);
      return result.changes === 1;
    },

    close() {
      db.close();
    }
  };
}

function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

export function createPaymeServer(store, options = {}) {
  const port = Number(options.port ?? process.env.PAYME_PORT ?? 3001);
  const merchantId = String(options.merchantId ?? process.env.PAYME_MERCHANT_ID ?? '').trim();
  const secretKey = String(options.secretKey ?? process.env.PAYME_SECRET_KEY ?? '').trim();

  const server = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/payme') {
      const authorization = req.headers.authorization ?? '';
      const expected = `Basic ${Buffer.from(`${merchantId}:${secretKey}`).toString('base64')}`;

      if (!merchantId || !secretKey || authorization !== expected) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(jsonRpcError(null, -32504, 'Insufficient privilege to perform this method')));
        return;
      }

      let body = '';
      req.on('data', chunk => {
        body += chunk;
        if (body.length > 65536) req.destroy();
      });

      req.on('end', () => {
        let request;
        try {
          request = JSON.parse(body);
        } catch {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(jsonRpcError(null, -32700, 'Parse error')));
          return;
        }

        try {
          const { id, method, params = {} } = request;
          let response;

          if (method === 'CheckPerformTransaction') {
            const order = store.findOrder(params.account?.order_id);
            if (!order) {
              response = jsonRpcError(id, -31050, 'Transaction was not found');
            } else if (Number(params.amount) !== order.amount_tiyin) {
              response = jsonRpcError(id, -31001, 'Incorrect amount');
            } else {
              response = { jsonrpc: '2.0', id, result: { allow: true } };
            }
          } else if (method === 'CreateTransaction') {
            const order = store.findOrder(params.account?.order_id);
            if (!order) {
              response = jsonRpcError(id, -31050, 'Transaction was not found');
            } else if (Number(params.amount) !== order.amount_tiyin) {
              response = jsonRpcError(id, -31001, 'Incorrect amount');
            } else {
              const existing = store.findTransaction(params.id);
              if (existing) {
                response = { jsonrpc: '2.0', id, result: {
                  create_time: existing.create_time,
                  transaction: existing.transaction_id,
                  state: existing.state
                } };
              } else {
                store.createTransaction(params.id, order, Number(params.time), Number(params.amount));
                response = { jsonrpc: '2.0', id, result: {
                  create_time: Number(params.time),
                  transaction: params.id,
                  state: 1
                } };
              }
            }
          } else if (method === 'PerformTransaction') {
            const transaction = store.findTransaction(params.id);
            if (!transaction) {
              response = jsonRpcError(id, -31003, 'Transaction was not found');
            } else {
              const performed = store.performTransaction(params.id);
              response = performed
                ? { jsonrpc: '2.0', id, result: { perform_time: performed.performTime, transaction: params.id, state: performed.state } }
                : jsonRpcError(id, -31008, 'Cannot perform transaction');
            }
          } else if (method === 'CheckTransaction') {
            const transaction = store.findTransaction(params.id);
            if (!transaction) {
              response = jsonRpcError(id, -31003, 'Transaction was not found');
            } else {
              response = { jsonrpc: '2.0', id, result: {
                create_time: transaction.create_time,
                perform_time: transaction.perform_time ?? 0,
                cancel_time: transaction.cancel_time ?? 0,
                transaction: transaction.transaction_id,
                state: transaction.state,
                reason: transaction.reason ?? null
              } };
            }
          } else if (method === 'CancelTransaction') {
            const transaction = store.findTransaction(params.id);
            if (!transaction) {
              response = jsonRpcError(id, -31003, 'Transaction was not found');
            } else {
              const canceled = store.cancelTransaction(params.id, Number(params.reason ?? 5));
              response = { jsonrpc: '2.0', id, result: {
                cancel_time: canceled.cancelTime,
                transaction: params.id,
                state: canceled.state
              } };
            }
          } else {
            response = jsonRpcError(id, -32601, 'Method not found');
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(response));
        } catch (error) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(jsonRpcError(request?.id ?? null, -32400, error.message)));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });

  return {
    start() {
      if (!merchantId || !secretKey) {
        console.warn('PAYME_MERCHANT_ID yoki PAYME_SECRET_KEY sozlanmagan. Payme callback o‘chirilgan.');
        return;
      }
      server.listen(port, () => {
        console.log(`Payme merchant callback ${port} portida ishga tushdi: POST /payme`);
      });
    },
    stop() {
      return new Promise(resolve => server.close(resolve));
    }
  };
}

export function createPaymeCheckoutUrl(merchantId, orderId, amountTiyin, returnUrl) {
  const parameters = [`m=${merchantId}`, `ac.order_id=${orderId}`, `a=${amountTiyin}`];
  if (returnUrl) parameters.push(`c=${returnUrl}`);
  return `https://checkout.paycom.uz/${Buffer.from(parameters.join(';')).toString('base64')}`;
}
