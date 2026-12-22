# Telegram AI Manzara Bot

Bu loyiha Telegram foydalanuvchisiga bir yoki bir nechta rasmni tanlangan shaharga/manzaraga joylashtirish imkonini beradi.

## Talablar

- Node.js 20 yoki undan yangi LTS
- Telegram BotFather tokeni
- Google AI Studio Gemini API kaliti

## O‘rnatish

1. Paketlarni o‘rnating:

```powershell
npm install
```

2. `.env.example` faylini `.env` deb nusxalang.
3. `.env` ichiga maxfiy kalitlarni yozing:

```env
BOT_TOKEN=Telegram_BotFather_tokeningiz
GEMINI_API_KEY=Google_AI_Studio_API_keyingiz
GEMINI_MODEL=gemini-nano-banana-3
DAILY_LIMIT=2
MAX_PHOTOS=5
MAX_IMAGE_MB=10
MAX_PHOTOS=20
PAYME_MERCHANT_ID=Payme_merchant_ID
PAYME_SECRET_KEY=Payme_secret_key
PAYME_PORT=3001
PAYME_RETURN_URL=https://sizning-domen.uz
```

Kalitlarni hech qachon chatga yubormang, logga yozmang yoki Gitga qo‘shmang.

4. Botni ishga tushiring:

```powershell
npm start
```

## Serverga joylashish

Ubuntu serverda Node.js 22.5 yoki undan yangi versiyani o‘rnating, keyin loyiha fayllarini serverga ko‘chiring:

```bash
npm install
npm start
```

Doimiy ishlab turishi uchun PM2 dan foydalaning:

```bash
npm install -g pm2
npm run start:pm2
pm2 save
pm2 startup
```

Bot Telegram Bot API bilan long polling orqali ishlaydi, shuning uchun botga alohida HTTPS porti kerak emas. Manual karta orqali chek tasdiqlash usuli ishlashi uchun serverga faqat chiqish interneti va `bot.sqlite` fayli uchun yozish huquqi yetarli.

Serverga ko‘chirishdan oldin `.env.example` asosida serverdagi `.env` faylini yarating. Maxfiy kalitlarni GitHubga qo‘shmang va `bot.sqlite` faylidan muntazam zaxira nusxasi oling.

## Ishlatish

1. `/start` buyrug‘ini yuboring.
2. Har foydalanuvchi bir martalik 1–2 ta rasm bepul oladi.
   3–10 ta rasm uchun 8000 so‘m, 11–20 ta rasm uchun 12000 so‘m paket sotib olinadi.
3. Tayyor manzarani yoki o‘z tavsifingizni tanlang.
4. “Rasmlarni tayyorlash” tugmasini bosing.
5. Bot Gemini bilan har rasmni alohida tayyorlaydi va natijalarni Telegramga rasm sifatida yuboradi.

Kunlik limit `Asia/Tashkent` vaqtiga ko‘ra yangilanadi. Bir muvaffaqiyatli rasm to‘plami bir limit hisoblanadi.

## Asosiy buyruqlar

- `/start` - yangi boshlash
- `/new` - joriy to‘plamni bekor qilib yangisini boshlash
- `/cancel` - joriy to‘plamni bekor qilish

## Karta yoki QR orqali to‘lov

Cheksiz va oson to‘lov oqimi:

1. Paket tugmasini bosing.
2. Uzcard yoki Toss kartasini tanlang.
3. Ko‘rsatilgan karta raqamiga to‘lov qiling yoki QR kodni oching.
4. To‘lov cheki rasmini botga yuboring.
5. Administrator chekni tekshiradi va tasdiqlaydi.

`.env` ichiga `PAYMENT_UZCARD_CARD_NUMBER`, `PAYMENT_UZCARD_CARD_HOLDER`, `PAYMENT_TOSS_CARD_NUMBER`, `PAYMENT_TOSS_CARD_HOLDER` va `PAYMENT_ADMIN_ID` qiymatlarini kiriting. QR havolalari mavjud bo‘lsa `PAYMENT_UZCARD_QR_URL` yoki `PAYMENT_TOSS_QR_URL` maydonlariga qo‘shiladi.

## Maxfiylik

Rasmlar tahrirlash uchun Gemini APIga yuboriladi. Mahalliy vaqtinchalik fayllar ishlov tugagach yoki xatolik yuz bergach o‘chiriladi. Foydalanuvchi va kunlik limitlar faqat SQLite bazasida saqlanadi.
