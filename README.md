# Zarralar bog‘i — yagona backend, umumiy database va real-time

Sayt endi statik frontend + bitta Node.js server (`server.js`) arxitekturasida ishlaydi.
Barcha foydalanuvchilar bitta SQLite bazasida (`data/garden.db`) ishlaydi va o‘zgarishlar
real vaqtda Server-Sent Events (SSE) orqali barcha ochiq sahifalarga yuboriladi.

## Ishga tushirish

Talab: **Node.js 22.5+** (loyihada 26.7.0 tekshirilgan). Tashqi paketlar kerak emas.

```bash
# 1) Admin hisobini yaratish yoki parolini almashtirish
npm run set-admin -- admin_zarralar "KuchliParol123"

# 2) Serverni ishga tushirish (sayt + API bitta portda: 9174)
npm start
```

Brauzerda oching: `http://127.0.0.1:9174/` — profil: `/profile`, admin: `/admin.html`.

Muhit o‘zgaruvchilari:
- `PORT` — port (standart `9174`).
- `GARDEN_DATA` — baza va yuklamalar papkasi (standart `./data`).
- `ADMIN_USER` / `ADMIN_PASS` — ishga tushishda adminni yaratish/yangilash.
- `GARDEN_ROUND_MS` — ovoz berish davomiyligi (standart `86400000` = 24 soat; testlar qisqartiradi).

Server ham statik fayllarni, ham `/api/*` ni beradi. `data/`, `lib/`, `server.js`, `tests/`
kabi fayllar ommaviy ochiq emas (faqat allowlist'dagi sahifa va rasm yo‘llari beriladi).

## Zaxira nusxa

```bash
npm run backup            # backups/garden-<sana>.db
# yoki admin panelda: "Bazani zaxiralash (.db)"
```

## Testlar

```bash
npm test
```

`tests/api.test.js` haqiqiy serverni vaqtincha ishga tushiradi va 3 ta foydalanuvchi
(A, B, C) + admin bilan 10 ta majburiy testni tekshiradi: umumiy reyting, ovozlar,
nom takliflari, izohlar, qayta ochilganda saqlanishi, shaxsiy ma’lumotlar himoyasi,
bir marta ovoz berish, real-time SSE, referal imkoniyatlari + rasm buyurtmalari,
admin amallari va xavfsizlik. 11/11 tekshiruv o‘tadi.

## Sahifalar va funksiyalar

- `/` — galereya: 4 uslub, 29 ko‘rinadigan obyekt, qidiruv, sana bo‘yicha guruhlash,
  Top Rated, Saqlangan, modal ko‘rish, reyting, izohlar, global chat, MP4 eksport,
  bildirishnoma qo‘ng‘irog‘i va **nom o‘zgartirish paneli** (har bir obyekt uchun).
- `/profile` — to‘liq profil sahifasi: ma’lumotlar, statistika kartalari, referal havolasi
  va tarix, 4 usulli rasm buyurtmalari, sozlamalar (avatar, ism, bio, parol, maxfiylik),
  bildirishnomalar.
- `/admin.html` — admin panel: sahnalar joylash (jonli 3D preview), rasm buyurtmalari
  (qabul qilish / tayyorlash / rad etish), nomlar va ovoz berish (teng ovozlarni hal qilish,
  to‘g‘ridan-to‘g‘ri nom o‘rnatish, tarix), reytinglar, foydalanuvchilar va rollar,
  referallar, umumiy xabar yuborish, audit jurnali, baza zaxirasi.
- `/viewer.html?id=...` — bazadagi yangi sahnalarni ko‘rsatish (eski `custom/<id>.json`
  va eski brauzerdagi IndexedDB sahnalar zaxira variant sifatida qolgan).

## Umumiy va shaxsiy ma’lumotlar

- **Ommaviy:** obyekt nomlari, reytinglar, ovozlar, nom takliflari, izohlar/chat, sahnalar.
- **Shaxsiy (faqat egasi yoki admin):** profil, referal havolasi va ro‘yxati, buyurtmalar
  va ularning fayllari, bildirishnomalar, saqlangan sahnalar.

Brauzerda `localStorage` da faqat sessiya tokeni saqlanadi (`garden.session.v2`).
Eski `garden.ratings.v2` / `garden.saved.v1` dagi shu foydalanuvchiga tegishli yozuvlar
birinchi kirishda serverga ko‘chiriladi.

## Nom o‘zgartirish qoidalari

- Har bir obyekt (barcha 33 ta, shu jumladan hech qachon o‘zgarmaganlari) uchun yangi nom taklif qilish mumkin.
- Birinchi taklif bilan 24 soatlik ovoz berish boshlanadi (server vaqti bo‘yicha).
- Har bir foydalanuvchi bitta obyekt uchun faqat bir marta ovoz beradi.
- Muddat tugagach eng ko‘p ovoz olgan nom avtomatik o‘rnatiladi (serverdagi fon vazifasi).
- Ovozlar teng bo‘lsa, holat `tied` bo‘ladi va admin g‘olibni tanlaydi.
- Har bir o‘zgarish `name_history` jadvalida va bildirishnomalarda saqlanadi.

## Referal va rasm buyurtmalari

- Har bir foydalanuvchida unikal `ref_code` bor; havola: `/index.html?ref=KOD`.
- Yangi foydalanuvchi ro‘yxatdan o‘tganda `referrals` ga bir marta yoziladi (soxta referal mumkin emas).
- Har bir referal egasiga 1 ta buyurtma imkoniyati beradi (har biri faqat bir marta ishlatiladi).
- Buyurtma holatlari: `pending` → `processing` → `ready` | `rejected`.
- Xususiy fayllar `data/uploads/` da saqlanadi va faqat `/api/orders/:id/file` orqali,
  egasi yoki admin tokeni bilan ochiladi (ommaviy havola yo‘q).

## Productionga chiqarish

Sayt ildiz domenida (`/`) yoki kichik yo‘lda (`/particle-garden/`) ishlay oladi: barcha ichki
havolalar nisbiy. `/profile` avtomatik `/profile/` ga yo‘naltiriladi.

Backend manzili `config.js` dagi `window.GARDEN_API` orqali sozlanadi. Bo‘sh bo‘lsa:
- `127.0.0.1`/`localhost` — `http://127.0.0.1:9174`
- `*.github.io` (GitHub Pages) — `https://zarralar.vilipay.uz`
- boshqa domenlar — shu domen (sayt va API bitta serverda).

**Muhim:** GitHub Pages faqat statik fayllarni ko‘rsatadi, Node backend va `/api` u yerda
ishlamaydi. Shuning uchun `node server.js` ni alohida ochiq manzilda (HTTPS) ishga tushiring
va `config.js` da `window.GARDEN_API = 'https://sizning-backend-manzilingiz';` deb yozing.
Yoki `node server.js` ni `zarralar.vilipay.uz` domeni orqasida (HTTPS reverse proxy bilan)
ishga tushiring — u holda `config.js` o‘zgartirilmaydi; eski `garden.php` endi frontend
tomonidan ishlatilmaydi. Backend topilmasa, sahifa oxirida ogohlantirish chiqadi va faqat
statik galereya ko‘rinadi.

Mavjud remote `garden.php` bazasi bo‘sh (stats/counts bo‘sh) edi; eski `custom/index.json`
yozuvlari galereyada zaxira sifatida ko‘rinishda qoladi.
