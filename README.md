# Zarralar bog‘i — yagona baza va real-time platforma

Sayt statik frontend (GitHub Pages’da ham ishlaydi) + **Supabase** backend
(PostgreSQL + PostgREST RPC + Realtime) arxitekturasida ishlaydi.
Barcha foydalanuvchilar bitta bazada ishlaydi: reyting, ovozlar, nom takliflari,
izohlar, referallar, buyurtmalar va bildirishnomalar hamma uchun bir xil.
O‘zgarishlar real vaqtda (WebSocket) barcha ochiq sahifalarga yetib boradi.

## Arxitektura

- **Frontend:** `index.html`, `social.js`, `profile/`, `admin.html`, `admin.js`, `viewer.html`, `app.js`.
  Backend manzili va anon kalit `config.js` da (`window.GARDEN_SUPABASE`).
- **Backend:** Supabase loyihasi — barcha mantiq `supabase/*.sql` fayllaridagi
  `garden_*` RPC funksiyalarida (SECURITY DEFINER). Jadvallar RLS bilan yopilgan:
  anon kalit faqat RPC orqali ishlaydi, jadvallarni to‘g‘ridan-to‘g‘ri o‘qib bo‘lmaydi.
- **Real-time:** har bir jadval o‘zgarishida trigger `realtime.send(...)` orqali
  `garden` kanaliga kichik signal yuboradi; mijoz buni olib, state’ni bazadan qayta yuklaydi.
  Zaxira sifatida 20 soniyalik polling ham bor.
- **Lokal Node server (ixtiyoriy):** `server.js` + `lib/*` (SQLite + SSE) eski usulda
  sinash uchun qolgan. Ishlatish uchun `config.js` da `window.GARDEN_SUPABASE = null`.

## Supabase sozlash

1. Supabase loyihasi: `https://vjekfdrqmadlevwzlfiu.supabase.co`.
2. Sxema va funksiyalarni qo‘llash (Management API token bilan):

```bash
# .env.local faylida: SUPABASE_ACCESS_TOKEN, SUPABASE_REF (commit qilinmaydi)
node scripts/supabase-apply.js
```

3. `config.js` da `url` va `anonKey` (ochiq kalit) yozilgan. `service_role` yoki
   boshqa maxfiy kalitlar hech qachon frontendga yozilmaydi.

## Sahifalar

- `/index.html` — galereya: 4 uslub, qidiruv, Top Rated, Saqlangan, modal ko‘rish,
  reyting, izohlar, global chat, MP4 eksport, bildirishnomalar va nom o‘zgartirish paneli.
- `/profile/` — profil: ma’lumotlar, statistika, referal havolasi va tarix, 4 usulli
  rasm buyurtmalari, sozlamalar (avatar, ism, bio, parol), bildirishnomalar.
- `/admin.html` — admin panel: sahnalar joylash, buyurtmalar, nomlar/ovozlar
  (teng ovozni hal qilish, to‘g‘ridan-to‘g‘ri nom, tarix), reytinglar,
  foydalanuvchilar/rollar, referallar, xabar yuborish, audit, zaxira nusxa.
- `/viewer.html?id=...` — bazadagi qo‘shilgan sahnalarni ko‘rsatish.

Admin hisobi: `admin_zarralar` (parolni birinchi kirishdan keyin profil sozlamalarida
almashtiring).

## Ma’lumotlar himoyasi

- Ommaviy: obyekt nomlari, reytinglar, ovozlar, takliflar, izohlar/chat, sahnalar.
- Shaxsiy (faqat egasi yoki admin): profil, referal ro‘yxati, buyurtmalar va ularning
  fayllari, bildirishnomalar, saqlangan sahnalar.
- Brauzerda `localStorage` da faqat sessiya tokeni saqlanadi (`garden.session.v2`).
- Parollar bcrypt bilan xeshlanadi; buyurtma fayllari bazada saqlanadi va
  `garden_order_file` RPC orqali faqat egasi/admin oladi.

## Nom o‘zgartirish qoidalari

- Har bir obyekt (33 ta ichki + qo‘shilgan sahnalar) uchun nom taklif qilish mumkin.
- Birinchi taklif bilan 24 soatlik ovoz berish boshlanadi (server vaqti).
- Har bir foydalanuvchi bitta obyekt uchun faqat bir marta ovoz beradi.
- Muddat tugagach eng ko‘p ovoz olgan nom avtomatik o‘rnatiladi
  (state so‘ralganda due roundlar yakunlanadi).
- Teng ovozda holat `tied` bo‘ladi va admin g‘olibni tanlaydi.
- Har bir o‘zgarish `name_history` da va bildirishnomalarda saqlanadi.

## Referal va rasm buyurtmalari

- Unikal `ref_code`; havola: `index.html?ref=KOD`.
- Yangi foydalanuvchi ro‘yxatdan o‘tganda referal bir marta yoziladi.
- Har bir referal 1 ta buyurtma imkoniyati beradi (faqat bir marta).
- Holatlar: `pending` → `processing` → `ready` | `rejected`.
- 4 usul: `particles`, `classic`, `ascii`, `3d`.

## Testlar

```bash
npm test              # lokal Node backend (SQLite + SSE) — 11/11
npm run test:supabase # Supabase backend (RPC + Realtime) — 11/11
```

`tests/supabase.test.js` 3 ta foydalanuvchi (`sbtest_*`) va vaqtinchalik admin bilan
10 ta majburiy testni tekshiradi: umumiy reyting, ovozlar, takliflar, izohlar,
qayta kirganda saqlanishi, shaxsiy ma’lumotlar himoyasi, bir marta ovoz berish,
real-time, referal + buyurtmalar, admin amallari, jadval/funksiya himoyasi.
Testdan keyin barcha test yozuvlari tozalanadi. Test uchun `.env.local` da
`SUPABASE_ACCESS_TOKEN` va `SUPABASE_REF` kerak.

## Zaxira nusxa

Admin panelda “Bazani zaxiralash” tugmasi Supabase’dan JSON zaxira nusxasini
(sessions va parol xeshlarisiz) yuklab oladi. Lokal serverda `npm run backup` SQLite
nusxasini `backups/` ga saqlaydi.
