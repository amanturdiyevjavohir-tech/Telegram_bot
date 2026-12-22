import 'dotenv/config';
import path from 'node:path';
import https from 'node:https';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Telegraf, Markup } from 'telegraf';
import { createGeminiClient } from './gemini.js';
import { createUsageStore } from './usage-limit.js';
import { createTempDirectory, isSupportedImage, normalizeImage, prepareImageForGemini, removeTempDirectory } from './image.js';
import { createPaymentStore, PHOTO_PACKAGES } from './payments.js';

const botToken = process.env.BOT_TOKEN;
const geminiApiKey = process.env.GEMINI_API_KEY;
if (!botToken) throw new Error('BOT_TOKEN .env faylida topilmadi');
if (!geminiApiKey) throw new Error('GEMINI_API_KEY .env faylida topilmadi');

const telegramAgent = new https.Agent({ family: 4, keepAlive: true });
const bot = new Telegraf(botToken, { telegram: { agent: telegramAgent } });
const gemini = createGeminiClient(geminiApiKey, process.env.GEMINI_MODEL ?? 'gemini-nano-banana-3');
const usage = createUsageStore(process.env.DATABASE_PATH ?? './bot.sqlite');
const dailyLimit = Number(process.env.DAILY_LIMIT ?? 2);

function isAdmin(ctx) {
  const configured = process.env.PAYMENT_ADMIN_ID?.trim();
  if (!configured) return false;

  const senderId = String(ctx.from?.id ?? '');
  const senderUsername = ctx.from?.username?.replace(/^@/, '').toLowerCase() ?? '';
  const normalized = configured.replace(/^@/, '').toLowerCase();

  return senderId === configured || senderUsername === normalized;
}
const maxPhotos = Math.min(Number(process.env.MAX_PHOTOS ?? 20), 20);
const maxImageBytes = Number(process.env.MAX_IMAGE_MB ?? 10) * 1024 * 1024;
const states = new Map();
const botMessageIds = new Map();
const payments = createPaymentStore(process.env.DATABASE_PATH ?? './bot.sqlite');

const scenes = {
  istanbul: 'Istanbul, Turkey: the Bosphorus waterfront, historic mosques, warm sunset, cinematic travel photography',
  tashkent: 'Tashkent, Uzbekistan: modern city boulevard and beautiful Uzbekistan architecture in soft daylight',
  paris: 'Paris, France: Eiffel Tower and elegant Parisian streets at golden hour, cinematic travel photography',
  dubai: 'Dubai, UAE: modern skyline, Burj Khalifa district, warm evening lights, cinematic travel photography',
  samarkand: 'Samarkand, Uzbekistan: Registan Square, historic madrasas, blue mosaics and warm golden sunlight',
  london: 'London, England: Big Ben, Westminster and the River Thames in elegant daylight',
  rome: 'Rome, Italy: the Colosseum and historic Roman streets in warm cinematic sunlight',
  newyork: 'New York City, USA: Manhattan skyline, iconic Times Square lights and cinematic urban atmosphere',
  tokyo: 'Tokyo, Japan: futuristic city streets, neon lights and traditional Japanese details',
  cape: 'Cape Town, South Africa: Table Mountain, ocean coastline and warm scenic sunset',
  mountain: 'A peaceful snowy mountain valley with pine trees and clear blue sky, cinematic landscape photography',
  beach: 'A tropical beach at sunset with turquoise water, palm trees and soft golden light'
};

const mainMenuKeyboard = () => Markup.keyboard([
  ['Yangi to‘plam', 'Obuna bo‘lish'],
  ['Qancha rasm?', 'Joriy holat'],
  ['Yozuvlarni tozalash']
]).resize();

const subscriptionKeyboard = () => Markup.inlineKeyboard([
  [Markup.button.callback('10 ta rasm - 8000 so‘m', 'pay:10')],
  [Markup.button.callback('20 ta rasm - 12000 so‘m', 'pay:20')],
  [Markup.button.callback('Bekor qilish', 'action:cancel')]
]);

const sceneKeyboard = () => Markup.inlineKeyboard([
  [Markup.button.callback('1. Istanbul', 'scene:istanbul'), Markup.button.callback('2. Toshkent', 'scene:tashkent')],
  [Markup.button.callback('3. Parij', 'scene:paris'), Markup.button.callback('4. Dubay', 'scene:dubai')],
  [Markup.button.callback('5. Samarqand', 'scene:samarkand'), Markup.button.callback('6. London', 'scene:london')],
  [Markup.button.callback('7. Rim', 'scene:rome'), Markup.button.callback('8. Nyu-York', 'scene:newyork')],
  [Markup.button.callback('9. Tokio', 'scene:tokyo'), Markup.button.callback('10. Keyptaun', 'scene:cape')],
  [Markup.button.callback('11. Tog‘', 'scene:mountain'), Markup.button.callback('12. Dengiz', 'scene:beach')],
  [Markup.button.callback('O‘zim xohlagan joyni yozaman', 'scene:custom')],
  [Markup.button.callback('Bekor qilish', 'action:cancel')]
]);

function getState(userId) {
  if (!states.has(userId)) {
    states.set(userId, { photos: [], stage: 'idle', scene: null, paymentOrderId: null, albumTimer: null, albumMediaGroupId: null, albumPhotoCount: 0 });
  }
  return states.get(userId);
}

function resetState(userId) {
  const state = getState(userId);
  if (state.albumTimer) clearTimeout(state.albumTimer);
  state.photos = [];
  state.scene = null;
  state.stage = 'idle';
  state.paymentOrderId = null;
  state.albumTimer = null;
  state.albumMediaGroupId = null;
  state.albumPhotoCount = 0;
}

async function clearBotMessages(ctx) {
  const chatId = ctx.chat?.id;
  const messageIds = botMessageIds.get(chatId) ?? [];

  for (const messageId of messageIds) {
    await ctx.telegram.deleteMessage(chatId, messageId).catch(() => {});
  }

  botMessageIds.delete(chatId);
}

bot.use(async (ctx, next) => {
  const originalReply = ctx.reply.bind(ctx);
  ctx.reply = async (...args) => {
    const sent = await originalReply(...args);
    if (sent?.chat?.id && sent?.message_id) {
      const chatId = sent.chat.id;
      const messageIds = botMessageIds.get(chatId) ?? [];
      messageIds.push(sent.message_id);
      if (messageIds.length > 200) messageIds.shift();
      botMessageIds.set(chatId, messageIds);
    }
    return sent;
  };
  await next();
});

function downloadHttps(url, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('Telegram fayl havolasi juda ko‘p redirect berdi'));
      return;
    }

    const request = https.get(url, response => {
      if ([301, 302, 307, 308].includes(response.statusCode)) {
        response.resume();
        if (!response.headers.location) {
          reject(new Error('Telegram redirect havolasini qaytarmadi'));
          return;
        }
        const redirectedUrl = new URL(response.headers.location, url).toString();
        downloadHttps(redirectedUrl, redirectCount + 1).then(resolve, reject);
        return;
      }

      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`Telegram rasmni yuklay olmadi: HTTP ${response.statusCode}`));
        return;
      }

      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxImageBytes * 2) {
          response.destroy();
          reject(new Error(`Rasm hajmi ${process.env.MAX_IMAGE_MB ?? 10} MB dan oshmasligi kerak`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        buffer: Buffer.concat(chunks),
        mimeType: response.headers['content-type']?.split(';')[0]?.toLowerCase() ?? null
      }));
      response.on('error', reject);
    });

    request.setTimeout(30000, () => request.destroy(new Error('Telegram rasm yuklashi vaqti tugadi')));
    request.on('error', error => {
      reject(new Error(`Telegram rasm yuklanmadi: ${error.code ?? error.name} - ${error.message}`));
    });
  });
}

async function downloadPhoto(ctx, fileId, mimeTypeHint = 'image/jpeg', fileName = '') {
  const fileLink = await ctx.telegram.getFileLink(fileId);
  const downloadedResponse = await downloadHttps(fileLink.href);

  const mimeType = downloadedResponse.mimeType
    ?? mimeTypeHint?.toLowerCase()
    ?? 'image/jpeg';

  if (!isSupportedImage(mimeType, fileName)) {
    throw new Error('Rasmni o‘qib bo‘lmadi. JPG, PNG, WEBP, GIF, BMP, TIFF, AVIF, HEIC, HEIF yoki SVG formatini yuboring');
  }

  const downloadedBuffer = downloadedResponse.buffer;
  if (downloadedBuffer.length > maxImageBytes) {
    throw new Error(`Rasm hajmi ${process.env.MAX_IMAGE_MB ?? 10} MB dan oshmasligi kerak`);
  }

  return prepareImageForGemini(downloadedBuffer);
}

async function sendPhotoHttps(chatId, filePath, caption, attempt = 1) {
  const token = process.env.BOT_TOKEN?.trim();
  const fileBuffer = await readFile(filePath);

  const boundary = `----botBoundary${Date.now()}${attempt}`;
  const header = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${chatId}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${caption}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="result.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([header, fileBuffer, footer]);

  return new Promise((resolve, reject) => {
    const request = https.request(
      `https://api.telegram.org/bot${token}/sendPhoto`,
      {
        method: 'POST',
        agent: telegramAgent,
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          'Connection': 'close'
        }
      },
      response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let result;
          try { result = JSON.parse(text); } catch { result = null; }

          if (response.statusCode >= 200 && response.statusCode < 300 && result?.ok) {
            resolve(result);
          } else if (attempt < 3) {
            setTimeout(() => sendPhotoHttps(chatId, filePath, caption, attempt + 1).then(resolve, reject), attempt * 3000);
          } else {
            reject(new Error(`Telegram sendPhoto HTTP ${response.statusCode}: ${result?.description ?? text.slice(0, 300)}`));
          }
        });
      }
    );

    request.setTimeout(120000, () => request.destroy(new Error('Telegram sendPhoto vaqti tugadi')));
    request.on('error', error => {
      if (attempt < 3) {
        setTimeout(() => sendPhotoHttps(chatId, filePath, caption, attempt + 1).then(resolve, reject), attempt * 3000);
      } else {
        reject(new Error(`Telegram sendPhoto xatosi: ${error.code ?? error.name} - ${error.message}`));
      }
    });
    request.end(body);
  });
}

async function askForScene(ctx, state) {
  state.stage = 'awaiting_scene';
  await ctx.reply(
    `${state.photos.length} ta rasm qabul qilindi.\n\nManzarani quyidagi mashhur joylardan tanlang yoki eng pastdagi “O‘zim xohlagan joyni yozaman” tugmasi orqali o‘zingiz yozing:`,
    sceneKeyboard()
  );
}

async function receiveImage(ctx, fileId, mimeTypeHint = 'image/jpeg', fileName = '') {
  const userId = ctx.from.id;
  const state = getState(userId);

  if (state.stage === 'processing') {
    await ctx.reply('Hozir rasmlar tayyorlanmoqda. Iltimos, tugashini kuting.');
    return;
  }

  if (state.photos.length >= maxPhotos) {
    await ctx.reply(`Bir to‘plamda maksimum ${maxPhotos} ta rasm bo‘lishi mumkin.`);
    return;
  }

  try {
    await ctx.reply('Iltimos, biroz kuting. Rasm qabul qilinib tayyorlanmoqda…');
    const downloaded = await downloadPhoto(ctx, fileId, mimeTypeHint, fileName);
    state.photos.push(downloaded);

    const mediaGroupId = ctx.message.media_group_id ?? null;
    if (mediaGroupId) {
      if (state.albumMediaGroupId === mediaGroupId) {
        state.albumPhotoCount += 1;
      } else {
        state.albumMediaGroupId = mediaGroupId;
        state.albumPhotoCount = 1;
      }
    } else {
      state.albumMediaGroupId = null;
      state.albumPhotoCount = 1;
    }

    if (state.albumTimer) clearTimeout(state.albumTimer);
    state.albumTimer = setTimeout(async () => {
      state.albumTimer = null;
      await askForScene(ctx, state).catch(() => {});
    }, ctx.message.media_group_id ? 900 : 300);

    if (!ctx.message.media_group_id) {
      clearTimeout(state.albumTimer);
      state.albumTimer = null;
      await askForScene(ctx, state);
    }
  } catch (error) {
    const cause = error?.cause ? ` (${error.cause.code ?? error.cause.message})` : '';
    await ctx.reply(`Rasm qabul qilinmadi: ${error.message}${cause}`);
  }
}

bot.start(async ctx => {
  resetState(ctx.from.id);

  await ctx.reply(
    'Assalomu alaykum! Men rasmlaringizni tanlangan shaharga yoki manzaraga joylashtiraman.\n\n' +
    'Rasmlarni alohida yoki bir nechta qilib yuboring. Bir nechta rasm bo‘lsa, har biri alohida tayyorlanadi.\n\n' +
    'Rasmlaringiz tahrirlash uchun Gemini xizmatiga yuboriladi.\n' +
    `Har foydalanuvchi bir martalik 2 ta bepul rasm oladi. Bir to‘plamda maksimum ${maxPhotos} ta rasm bor.`,
    mainMenuKeyboard()
  );
});

bot.command('new', async ctx => {
  resetState(ctx.from.id);
  await ctx.reply('Yangi to‘plam boshlandi. Rasmlaringizni yuboring.', mainMenuKeyboard());
});

bot.command('subscribe', async ctx => {
  await ctx.reply('Rasm paketlarini tanlang:', subscriptionKeyboard());
});

bot.command('cancel', async ctx => {
  resetState(ctx.from.id);
  await ctx.reply('Joriy to‘plam bekor qilindi.', mainMenuKeyboard());
});

bot.command('clear', async ctx => {
  resetState(ctx.from.id);
  await clearBotMessages(ctx);
  await ctx.reply('Botning joriy xabarlari tozalandi. Yozishmalarni qayta boshlash mumkin.', mainMenuKeyboard());
});

bot.command('users', async ctx => {
  if (!isAdmin(ctx)) {
    await ctx.reply('Bu buyruq faqat administrator uchun.');
    return;
  }

  const credits = payments.listCredits(100);
  const orders = payments.listOrders(100);
  const usageRows = usage.listUsage(100);
  const approved = orders.filter(order => order.status === 'approved');
  const pending = orders.filter(order => order.status === 'pending');

  const lines = [`Obunachilar va foydalanish`, `Tasdiqlangan to‘lovlar: ${approved.length}`, `Kutilayotgan to‘lovlar: ${pending.length}`, `Jami kredit egasi: ${credits.length}`, ''];

  if (credits.length) {
    lines.push('Rasm krediti bor foydalanuvchilar:');
    for (const credit of credits.slice(0, 30)) {
      lines.push(`• ${credit.user_id} - ${credit.balance} rasm`);
    }
  } else {
    lines.push('Hozircha rasm krediti bor foydalanuvchi yo‘q.');
  }

  if (usageRows.length) {
    lines.push('', 'So‘nggi foydalanish:');
    for (const row of usageRows.slice(0, 20)) {
      lines.push(`• ${row.user_id} - ${row.day}: ${row.count} ta paket`);
    }
  }

  await ctx.reply(lines.join('\n'), mainMenuKeyboard());
});

bot.command('status', async ctx => {
  const state = getState(ctx.from.id);
  const balance = payments.getBalance(ctx.from.id);
  await ctx.reply(
    `Joriy holat:\n` +
    `• Joriy to‘plam: ${state.photos.length}/${maxPhotos} rasm\n` +
    `• Qolgan rasm krediti: ${balance} ta\n` +
    `• Bir martalik bepul kredit: 2 ta rasm\n` +
    `• Maksimum bir to‘plam: ${maxPhotos} ta rasm`,
    mainMenuKeyboard()
  );
});

bot.hears('Yangi to‘plam', async ctx => {
  resetState(ctx.from.id);
  await ctx.reply('Yangi to‘plam boshlandi. Rasmlaringizni yuboring.', mainMenuKeyboard());
});
bot.hears('Joriy holat', async ctx => {
  const state = getState(ctx.from.id);
  const balance = payments.getBalance(ctx.from.id);
  await ctx.reply(
    `Joriy holat:\n` +
    `• Joriy to‘plam: ${state.photos.length}/${maxPhotos} rasm\n` +
    `• Qolgan rasm krediti: ${balance} ta\n` +
    `• Bir martalik bepul kredit: 2 ta rasm\n` +
    `• Maksimum bir to‘plam: ${maxPhotos} ta rasm`,
    mainMenuKeyboard()
  );
});
bot.hears('Yozuvlarni tozalash', async ctx => {
  resetState(ctx.from.id);
  await clearBotMessages(ctx);
  await ctx.reply('Botning joriy xabarlari tozalandi. Yozishmalarni qayta boshlash mumkin.', mainMenuKeyboard());
});
bot.hears('Obuna bo‘lish', async ctx => {
  await ctx.reply(
    'Rasm paketlarini tanlang:',
    subscriptionKeyboard()
  );
});
bot.hears('Qancha rasm?', async ctx => {
  await ctx.reply(
    'Bepul: har foydalanuvchiga bir martalik 2 ta rasm.\n' +
    'Pullik: 3–10 ta rasm 8000 so‘m, 11–20 ta rasm 12000 so‘m.',
    mainMenuKeyboard()
  );
});

bot.on('photo', async ctx => {
  const userId = ctx.from.id;
  const state = getState(userId);

  if (state.stage === 'awaiting_payment_receipt' && state.paymentOrderId) {
    const adminId = process.env.PAYMENT_ADMIN_ID?.trim();
    if (!adminId) {
      await ctx.reply('To‘lov tekshiruvi uchun administrator sozlanmagan.');
      return;
    }

    const order = payments.findOrder(state.paymentOrderId);
    const adminChatId = /^\d+$/.test(adminId) ? adminId : `@${adminId.replace(/^@/, '')}`;
    await ctx.telegram.sendPhoto(adminChatId, ctx.message.photo.at(-1).file_id, {
      caption:
        `Yangi to‘lov cheki\n` +
        `Order: ${state.paymentOrderId}\n` +
        `Foydalanuvchi: ${ctx.from.first_name ?? ''} (@${ctx.from.username ?? 'yoq'})\n` +
        `Telegram ID: ${userId}\n` +
        `Paket: ${order?.photos ?? 0} ta rasm\n` +
        `Summa: ${(order?.amount_tiyin ?? 0) / 100} so‘m`,
      ...Markup.inlineKeyboard([
        [Markup.button.callback('Tasdiqlash', `payment:approve:${state.paymentOrderId}`)],
        [Markup.button.callback('Rad etish', `payment:reject:${state.paymentOrderId}`)]
      ])
    });

    state.stage = 'payment_pending';
    await ctx.reply('Chek administratorga yuborildi. To‘lov tekshirilgach rasm kreditlari qo‘shiladi.');
    return;
  }

  const largest = ctx.message.photo.at(-1);
  await receiveImage(ctx, largest.file_id, 'image/jpeg');
});

bot.on('document', async ctx => {
  const document = ctx.message.document;
  await receiveImage(ctx, document.file_id, document.mime_type, document.file_name ?? '');
});

bot.action(/^scene:(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  const sceneKey = ctx.match[1];
  const state = getState(ctx.from.id);

  if (sceneKey === 'custom') {
    state.stage = 'awaiting_custom_scene';
    await ctx.editMessageText('O‘zingiz xohlagan joy yoki manzarani yozing.\n\nMasalan: “Samarqand, Registan maydoni, quyosh botishi” yoki “Qishloqdagi eski uy, yoz fasli”');
    return;
  }

  if (!scenes[sceneKey]) {
    await ctx.reply('Noma’lum manzara tanlandi.');
    return;
  }

  state.scene = scenes[sceneKey];
  state.stage = 'ready';
  await ctx.editMessageText(
    `${state.photos.length} ta rasm tanlandi. Rasmlarni tayyorlashni boshlashga tayyormisiz?`,
    Markup.inlineKeyboard([
      [Markup.button.callback('Rasmlarni tayyorlash', 'action:create')],
      [Markup.button.callback('Bekor qilish', 'action:cancel')]
    ])
  );
});

bot.action('action:cancel', async ctx => {
  await ctx.answerCbQuery();
  const state = getState(ctx.from.id);
  if (state.albumTimer) clearTimeout(state.albumTimer);
  state.photos = [];
  state.scene = null;
  state.stage = 'idle';
  state.albumMediaGroupId = null;
  state.albumPhotoCount = 0;
  await ctx.editMessageText('To‘plam bekor qilindi. Yangi rasm yuborsangiz, qaytadan boshlanadi.');
});

bot.on('text', async (ctx, next) => {
  const text = ctx.message.text?.trim();
  if (!text || text.startsWith('/')) return next();

  const state = getState(ctx.from.id);
  if (state.stage !== 'awaiting_custom_scene') return next();

  state.scene = text;
  state.stage = 'ready';
  await ctx.reply(
    `${state.photos.length} ta rasm tanlandi. Rasmlarni tayyorlashni boshlashga tayyormisiz?`,
    Markup.inlineKeyboard([
      [Markup.button.callback('Rasmlarni tayyorlash', 'action:create')],
      [Markup.button.callback('Bekor qilish', 'action:cancel')]
    ])
  );
});

bot.action(/^pay:(10|20)$/, async ctx => {
  await ctx.answerCbQuery();
  const photos = Number(ctx.match[1]);
  const packageData = PHOTO_PACKAGES[photos];

  await ctx.reply(
    `${photos} ta rasm paketi: ${packageData.amountTiyin / 100} so‘m.\n\nQaysi karta orqali to‘lov qilasiz?`,
    Markup.inlineKeyboard([
      [Markup.button.callback('Uzcard kartasi', `pay-card:${photos}:uzcard`)],
      [Markup.button.callback('Toss kartasi', `pay-card:${photos}:toss`)],
      [Markup.button.callback('Bekor qilish', 'action:cancel')]
    ])
  );
});

bot.action(/^pay-card:(10|20):(uzcard|toss)$/, async ctx => {
  await ctx.answerCbQuery();
  const photos = Number(ctx.match[1]);
  const cardType = ctx.match[2];
  const packageData = PHOTO_PACKAGES[photos];

  const cardNumber = process.env[
    cardType === 'uzcard' ? 'PAYMENT_UZCARD_CARD_NUMBER' : 'PAYMENT_TOSS_CARD_NUMBER'
  ]?.trim();
  const cardHolder = process.env[
    cardType === 'uzcard' ? 'PAYMENT_UZCARD_CARD_HOLDER' : 'PAYMENT_TOSS_CARD_HOLDER'
  ]?.trim();
  const qrUrl = process.env[
    cardType === 'uzcard' ? 'PAYMENT_UZCARD_QR_URL' : 'PAYMENT_TOSS_QR_URL'
  ]?.trim();

  if (!cardNumber) {
    await ctx.reply(`${cardType === 'uzcard' ? 'Uzcard' : 'Toss'} kartasi hozircha sozlanmagan. Administratorga murojaat qiling.`);
    return;
  }

  const orderId = randomUUID();
  payments.createOrder(orderId, ctx.from.id, photos);
  const state = getState(ctx.from.id);
  state.stage = 'awaiting_payment_receipt';
  state.paymentOrderId = orderId;

  const buttons = [[Markup.button.callback('Chekni yubordim', `payment:receipt:${orderId}`)]];
  if (qrUrl) buttons.unshift([Markup.button.url('QR kodni ochish', qrUrl)]);

  await ctx.reply(
    `${cardType === 'uzcard' ? 'Uzcard' : 'Toss'} karta bilan to‘lov\n` +
    `Paket: ${photos} ta rasm - ${packageData.amountTiyin / 100} so‘m\n\n` +
    `Karta raqami: ${cardNumber}\n` +
    `Karta egasi: ${cardHolder || 'Administrator'}\n` +
    `Izohga Telegram ID: ${ctx.from.id}\n` +
    `Buyurtma kodi: ${orderId}\n\n` +
    'To‘lovni amalga oshirgach, chek rasmini shu chatga yuboring.',
    Markup.inlineKeyboard(buttons)
  );
});

bot.action(/^payment:receipt:(.+)$/, async ctx => {
  await ctx.answerCbQuery('Endi to‘lov cheki rasmini shu chatga yuboring.');
});

bot.action(/^payment:(approve|reject):(.+)$/, async ctx => {
  await ctx.answerCbQuery();
  if (!isAdmin(ctx)) {
    await ctx.reply('Bu amal faqat administrator uchun.');
    return;
  }

  const [, action, orderId] = ctx.match;
  const order = action === 'approve'
    ? payments.approveManualOrder(orderId)
    : payments.rejectManualOrder(orderId);

  if (!order) {
    await ctx.editMessageText('Buyurtma topilmadi.');
    return;
  }

  if (action === 'approve') {
    await ctx.editMessageText(`To‘lov tasdiqlandi. ${order.photos} ta rasm krediti qo‘shildi.\nOrder: ${orderId}`);
    await ctx.telegram.sendMessage(order.user_id, `${order.photos} ta rasm uchun to‘lov tasdiqlandi. Endi rasmlarni yuborib tayyorlashingiz mumkin.`).catch(() => {});
  } else {
    await ctx.editMessageText(`To‘lov rad etildi.\nOrder: ${orderId}`);
    await ctx.telegram.sendMessage(order.user_id, 'To‘lov cheki tasdiqlanmadi. Administrator bilan bog‘laning.').catch(() => {});
  }
});

bot.action('action:create', async ctx => {
  await ctx.answerCbQuery();
  const userId = ctx.from.id;
  const state = getState(userId);

  if (state.stage === 'processing') return;
  if (!state.scene || state.photos.length === 0) {
    await ctx.reply('Avval rasm yuboring va manzarani tanlang.');
    return;
  }

  const requiredPhotos = state.photos.length <= 10 ? 10 : 20;
  const balance = payments.getBalance(userId);

  if (balance < state.photos.length) {
    const packageData = PHOTO_PACKAGES[requiredPhotos];
    await ctx.reply(
      `${state.photos.length} ta rasm uchun to‘lov kerak. ${requiredPhotos} ta rasm paketi narxi ${packageData.amountTiyin / 100} so‘m.`,
      Markup.inlineKeyboard([[Markup.button.callback(`${requiredPhotos} ta rasm - ${packageData.amountTiyin / 100} so‘m`, `pay:${requiredPhotos}`)]])
    );
    return;
  }

  if (!payments.consume(userId, state.photos.length)) {
    await ctx.reply('Rasm krediti yetarli emas. Iltimos, paket sotib oling.');
    return;
  }

  state.stage = 'processing';
  await ctx.editMessageText('Iltimos, biroz kuting. Rasmlar tayyorlanmoqda. Bu bir necha daqiqa vaqt olishi mumkin.');

  let tempDirectory;
  try {
    tempDirectory = await createTempDirectory();

    for (let index = 0; index < state.photos.length; index += 1) {
      await ctx.reply(`Iltimos, biroz kuting. ${index + 1}/${state.photos.length} ta rasm Gemini bilan tayyorlanmoqda…`);
      const photo = state.photos[index];
      const result = await gemini.editImage(photo.buffer, photo.mimeType, state.scene);
      const editedPath = path.join(tempDirectory, `edited-${index + 1}.jpg`);
      await normalizeImage(result.buffer, editedPath);
      await sendPhotoHttps(ctx.chat.id, editedPath, index === 0
        ? 'Tayyor. Rasmingizga yangi manzara qo‘shildi.'
        : `Tayyor rasm ${index + 1}/${state.photos.length}`);
    }

  } catch (error) {
    await ctx.reply(`Xatolik yuz berdi: ${error.message}`);
  } finally {
    if (tempDirectory) await removeTempDirectory(tempDirectory).catch(() => {});
    state.photos = [];
    state.scene = null;
    state.stage = 'idle';
    state.albumMediaGroupId = null;
    state.albumPhotoCount = 0;
  }
});

bot.catch(async (error, ctx) => {
  console.error('Bot xatosi:', error.message);
  if (ctx?.reply) await ctx.reply('Kutilmagan xatolik yuz berdi. /start buyrug‘i bilan qayta boshlang.').catch(() => {});
});

async function shutdown(signal) {
  await bot.stop(signal);
  payments.close();
  usage.close();
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

bot.telegram.setMyCommands([
  { command: 'start', description: 'Bosh menyuni ochish' },
  { command: 'new', description: 'Yangi rasm to‘plami' },
  { command: 'subscribe', description: 'Obuna va rasm paketlari' },
  { command: 'status', description: 'Qoldiq va joriy holat' },
  { command: 'clear', description: 'Bot xabarlarini tozalash' },
  { command: 'users', description: 'Obunachilar va to‘lovlar (admin)' },
  { command: 'cancel', description: 'Joriy to‘plamni bekor qilish' }
]).catch(error => console.error('Menyu buyruqlari o‘rnatilmadi:', error.message));

bot.launch({ dropPendingUpdates: true }).then(() => {
  console.log('Telegram bot ishga tushdi');
}).catch(error => {
  console.error('Telegram bot ishga tushmadi:', error);
  process.exitCode = 1;
});
