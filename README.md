# Sohbet · Gerçek Zamanlı Mesajlaşma

**Tarayıcıda çalışan bir sohbet uygulaması.** Açık odalara katıl, davetle açılan özel odalar oluştur veya doğrudan mesaj gönder. Mesajlar Socket.IO üzerinden anında iletilir ve PostgreSQL'de saklanır.

[![CI](https://github.com/aardaagul/realtime-chat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aardaagul/realtime-chat/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-087ea4?logo=react&logoColor=white)](https://react.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![MIT Lisansı](https://img.shields.io/badge/Lisans-MIT-576848)](LICENSE)

## Ekran görüntüleri

| Masaüstü | Mobil |
| --- | --- |
| ![Mesaj geçmişi ve çevrimiçi üyelerle masaüstü sohbet ekranı](docs/masaustu.png) | ![Tek panelde mobil sohbet ekranı](docs/mobil.png) |

[Giriş ekranı](docs/giris.png) · [Yerel demo](#yerel-demo)

## Özellikler

- **Hesap ve profil** · Kayıt, giriş, çıkış, görünen ad, avatar ve şifre değişikliği. Görünen ad boşsa kullanıcı adı gösterilir. Şifre değiştiğinde açık oturumlar iptal edilir.
- **Odalar ve DM** · Açık odaları keşfetme, özel odalara davet, üyelik ve oda sahibi rolleri. Her kullanıcı çifti için tek bir DM.
- **Gerçek zamanlı mesajlar** · Optimistic UI, gönderim durumu, düzenleme, soft delete ve katılım bildirimleri.
- **Mesaj geçmişi** · İlk 30 mesaj, yukarı kaydırırken imleç tabanlı sayfalama ve geçmiş okunurken yeni mesaj bildirimi.
- **Çevrimiçi durum** · Son bağlantı kapanana kadar çevrimiçi görünme, son görülme zamanı ve otomatik kapanan yazıyor göstergesi.
- **Bağlantı kurtarma** · Artan bekleme aralıklarıyla yeniden bağlanma, odaya yeniden abone olma ve kaçırılan mesajları PostgreSQL'den alma. Çevrimdışı gönderimlerde tekrar deneme aynı `clientId` değerini kullanır.

## Yerel demo

Gereksinim Docker ve Docker Compose V2.

```bash
git clone https://github.com/aardaagul/realtime-chat.git
cd realtime-chat
docker compose up --build
```

Uygulamayı [localhost:3000](http://localhost:3000) adresinde aç. İki ayrı tarayıcı profiliyle iki hesap oluştur, ilk hesapla açık bir oda aç ve ikinci hesapla katıl. Veritabanı şeması sunucu başlarken uygulanır. PostgreSQL verileri `pgdata` biriminde saklanır.

Docker dışında Node.js 24.7+ ve PostgreSQL 17 ile çalıştırmak için `chat` ve `chat_test` veritabanlarını oluştur, `.env.example` dosyasını `.env` olarak kopyala ve bağlantı ayarlarını doldur.

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm ci
npm run build
npm start
```

Üretilen değeri `.env` içindeki `JWT_SECRET` alanına yaz. Geliştirme sırasında iki terminalde `npm run dev` ve `npm run dev:client` kullan. Vite [localhost:5173](http://localhost:5173) üzerinden REST ve Socket.IO isteklerini sunucuya aktarır.

| Değişken | Kullanım |
| --- | --- |
| `DATABASE_URL` | Uygulamanın PostgreSQL bağlantısı. Compose servisler arası bağlantıyı kurar. |
| `TEST_DATABASE_URL` | Testlerin geçici şema açıp kapatacağı PostgreSQL veritabanı. |
| `JWT_SECRET` | En az 32 baytlık imza anahtarı. Compose yerel modda boşsa rastgele bir anahtar üretir. |
| `APP_ORIGIN` | İzin verilen tam origin değerleri. Birden fazla değer virgülle ayrılır. |
| `PORT`, `HOST` | Node.js dinleme portu ve adresi. Varsayılan değerler `3000` ve `0.0.0.0`. |
| `HOST_PORT`, `POSTGRES_PASSWORD` | Compose için yerel yayın portu ve PostgreSQL parolası. |

## Mimari

```mermaid
flowchart LR
  C["Tarayıcı · React"]
  A["Express · REST API"]
  S["Socket.IO · canlı olaylar"]
  D[("PostgreSQL")]
  C -->|"HTTPS · Bearer JWT"| A
  C <-->|"WebSocket veya polling · JWT"| S
  A -->|"Parametreli SQL"| D
  S -->|"Üyelik, oturum, mesajlar"| D
```

REST ve socket bağlantıları aynı 30 dakikalık JWT'yi ve veritabanındaki oturumu doğrular. Socket bağlantısı kurulunca kullanıcının katıldığı kanallara abone olunur. Oda üyeliğini etkileyen işlemler ve mesaj yazımı aynı PostgreSQL işlem kilidini kullanır. İmleç mesaj kimliğine dayanır. Yeniden bağlantıda istemci görüntülenen aralığı tekrar okur ve yeni kayıtlar için ileri sayfalar.

Çevrimiçi durum, kullanıcı başına açık socket sayısından hesaplanır. İlk bağlantı `ONLINE` olayını, son bağlantının kapanması `OFFLINE` olayını üretir ve `last_seen` alanını günceller. Yazıyor bilgisi sekme bazında tutulur, oda içinde kullanıcı bazında birleştirilir ve 3 saniyelik zaman aşımıyla temizlenir.

### Veritabanı

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : opens
  USERS ||--o{ ROOM_MEMBERS : joins
  ROOMS ||--o{ ROOM_MEMBERS : contains
  ROOMS ||--o{ MESSAGES : contains
  USERS o|--o{ MESSAGES : sends
```

- `users` tablosunda kullanıcı adı ve e-posta benzersizdir.
- `room_members` üyelik çiftini birincil anahtarla, oda sahipliğini koşullu benzersiz indeksle korur.
- `rooms` tablosunda sıralı DM kullanıcı çifti benzersizdir.
- `messages` tablosunda `(room_id, created_at)` ve imleç için `(room_id, id)` indeksleri vardır. `(room_id, sender_id, client_id)` bir yeniden denemenin çift kayıt üretmesini engeller.
- Silinen mesajlar `deleted_at` ile işaretlenir. API yanıtı içerik alanını `null` döndürür.

## REST API

`/api` taban yolunu kullanır. Sağlık denetimi, kayıt ve giriş dışındaki istekler `Authorization: Bearer <token>` başlığını ister.

| Yöntem | Yol | İşlem |
| --- | --- | --- |
| GET | `/health` | Sunucu ve veritabanı sağlık denetimi |
| POST | `/auth/register` | `{ username, email, password }` ile kayıt |
| POST | `/auth/login` | `{ email, password }` ile giriş |
| POST | `/auth/logout` | Açık oturumu iptal et |
| GET / PATCH | `/auth/me` | Profili oku veya `{ username, avatarUrl, displayName? }` ile güncelle. Görünen adı kaldırmak için `null` gönder. |
| POST | `/auth/password` | `{ currentPassword, newPassword }` ile şifreyi değiştir |
| GET / POST | `/rooms` | Katılınan odalar veya `{ name, description, kind }` ile oluşturma. Tür `PUBLIC` ya da `PRIVATE`. |
| GET | `/rooms/public?q=` | Açık odaları listele veya ada göre filtrele |
| GET / DELETE | `/rooms/:id` | Oda ayrıntısı veya oda sahibinin odayı silmesi |
| POST | `/rooms/:id/join`, `/rooms/:id/leave` | Açık odaya katıl veya üyeliği sonlandır |
| POST | `/rooms/:id/invite` | Oda sahibi `{ userId }` ile doğrudan üyelik verir |
| GET | `/rooms/:id/members` | Oda üyeleri ve çevrimiçi durumları |
| DELETE | `/rooms/:id/members/:userId` | Oda sahibi üyeyi çıkarır |
| GET | `/rooms/:id/messages?limit=30&before=<id>` | Önceki mesajlar. `after` ve `from` ileri okumada kullanılır. |
| POST | `/dm/:userId` | DM aç veya var olan odayı döndür |
| GET | `/users/search?q=` | Kullanıcı adına göre ara |

Tarihçe yanıtı `{ items, nextCursor }` biçimindedir. Kimlikler ondalık dizelerdir ve sayfa 1–50 öğe içerir. REST hataları `{ code, message }` biçiminde döner ve uygun HTTP durum kodunu kullanır.

## Socket.IO olayları

Bağlanırken `auth: { token }` gönder. İstemci olayları onay gerekirse `{ ok, data }` ya da `{ ok: false, error: { code, message } }` döndürür. Socket üzerinden yapılan oda katılma ve ayrılma işlemleri aboneliği yönetir. Kalıcı üyelik değişiklikleri REST üzerinden yapılır.

| Yön | Olay | Veri |
| --- | --- | --- |
| İstemci → Sunucu | `room:join`, `room:leave` | `{ roomId }` |
| İstemci → Sunucu | `message:send` | `{ roomId, content, clientId }` |
| İstemci → Sunucu | `message:edit` | `{ messageId, content }` |
| İstemci → Sunucu | `message:delete` | `{ messageId }` |
| İstemci → Sunucu | `typing:start`, `typing:stop` | `{ roomId }` |
| Sunucu → İstemci | `session:ready` | Doğrulama ve oda abonelikleri tamamlandı |
| Sunucu → İstemci | `message:new`, `message:updated` | Mesaj nesnesi |
| Sunucu → İstemci | `message:deleted` | `{ messageId, roomId, deletedAt }` |
| Sunucu → İstemci | `typing:update` | `{ roomId, users }` |
| Sunucu → İstemci | `presence:update` | `{ userId, status, lastSeen }` |
| Sunucu → İstemci | `room:member_joined` | `{ roomId, user }` |
| Sunucu → İstemci | `room:member_left` | `{ roomId, userId }` |
| Sunucu → İstemci | `room:changed`, `room:removed` | `{ roomId }` |
| Sunucu → İstemci | `room:profile_changed` | `{ userId }` |
| Sunucu → İstemci | `error` | `{ code, message }` |

## Güvenlik

Parolalar Argon2id ile hashlenir. Zod, REST ve socket girdilerini doğrular. Mesajlar React tarafından düz metin olarak gösterilir. Üyelik ve mesaj sahipliği sunucuda kontrol edilir. Varsayılan mesaj sınırı kullanıcı başına 10 saniyede 10 yeni mesajdır. CORS ve WebSocket origin kontrolleri aynı izin listesini kullanır. `.env` Git tarafından izlenmez.

## Test ve dağıtım

```bash
npm run lint
npm test
npm run build
docker compose config --quiet
```

`npm test` birim ve PostgreSQL entegrasyon testlerini birlikte çalıştırır. CI ayrıca Docker Compose ile uygulamanın ve PostgreSQL'in açıldığını kontrol eder. Playwright ile iki bağımsız tarayıcı oturumunda kayıt, oda katılımı, canlı mesaj, düz metin gösterimi, düzenleme ve mobil panel geçişleri kontrol edildi.

Harici dağıtım için WebSocket destekleyen bir Docker sunucusu ve kalıcı PostgreSQL kullan. HTTPS adresini `APP_ORIGIN` değerine ekle ve sabit bir `JWT_SECRET` ayarla. Herkese açık bir sunucuda ters proxy, WebSocket yükseltmesini ve TLS'yi yönetir.

## Sınırlar ve sonraki adımlar

- Çevrimiçi durum, yazıyor bilgisi ve hız sınırı tek sunucu örneği için tasarlandı. Birden fazla sunucu için ortak durum deposu ve Socket.IO adapter gerekir.
- İstemcide bekleyen mesajlar geçici tutulur. Kalıcı gönderim kuyruğu, okundu bilgisi ve dosya paylaşımı sonraki sürümlere bırakıldı.
- Oda sahibi, sahipliği devretmeden odadan ayrılamaz. MVP'de oda sahibinin kullanabileceği işlem odayı silmektir.

## Geliştirici

[Muhammed Arda Gül](https://github.com/aardaagul) · [MIT lisansı](LICENSE)
