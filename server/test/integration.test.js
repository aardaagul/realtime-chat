import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { io } from 'socket.io-client';
import { createApp } from '../src/app.js';
import { tokens } from '../src/auth.js';
import { createPool, migrate } from '../src/db.js';

const database = process.env.TEST_DATABASE_URL;
const secret = 'integration-test-only-secret-do-not-use-in-app';
const schema = 'chat_test_' + randomUUID().replaceAll('-', '');
const clients = new Set();
let admin, pool, app, base;
const password = 'SohbetTest2026';

before(async () => {
  if (!database) throw new Error('TEST_DATABASE_URL gerekli. Bir PostgreSQL test veritabanı seç.');
  admin = createPool(database);
  await admin.query('CREATE SCHEMA ' + schema);
  const url = new URL(database);
  url.searchParams.set('options', '-c search_path=' + schema);
  pool = createPool(url.toString());
  await migrate(pool);
  await migrate(pool);
  app = createApp({ pool, secret, origins: ['https://chat.example.test'] });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  base = 'http://127.0.0.1:' + app.server.address().port;
});

after(async () => {
  for (const client of clients) client.close();
  if (app) await app.close();
  if (pool) await pool.end();
  if (admin) {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
  }
});

async function api(path, { token, method = 'GET', body, origin } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  if (origin) headers.Origin = origin;
  const response = await fetch(base + '/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, data: response.status === 204 ? null : await response.json() };
}

const post = (path, token, body) => api(path, { token, body, method: 'POST' });
const addUser = async (username) => {
  const result = await post('/auth/register', null, { username, email: username + '@example.test', password });
  assert.equal(result.status, 201);
  return result.data;
};
const addRoom = async (token, name, kind = 'PUBLIC') => {
  const result = await post('/rooms', token, { name, kind });
  assert.equal(result.status, 201);
  return result.data.id;
};
const newSocket = (token) => {
  const socket = io(base, { auth: { token }, reconnection: false, autoConnect: false, transports: ['websocket'] });
  clients.add(socket);
  return socket;
};
function event(socket, name, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(name, handler);
      reject(new Error('Timed out waiting for ' + name));
    }, 4000);
    function handler(data) {
      if (!predicate(data)) return;
      clearTimeout(timer);
      socket.off(name, handler);
      resolve(data);
    }
    socket.on(name, handler);
  });
}
async function connect(token) {
  const socket = newSocket(token);
  const waiting = event(socket, 'session:ready');
  socket.connect();
  await waiting;
  return socket;
}
const emit = (socket, name, data) => socket.timeout(3500).emitWithAck(name, data);
const send = (socket, roomId, content, clientId = randomUUID()) => emit(socket, 'message:send', { roomId, content, clientId });

test('register, duplicate account, login, profile, password change and logout', async () => {
  const session = await addUser('test_auth');
  const { user, token } = session;
  assert.equal((await api('/auth/me', { token })).data.id, user.id);
  assert.equal((await post('/auth/register', null, { username: user.username, email: user.email, password })).status, 409);
  assert.equal((await post('/auth/login', null, { email: user.email, password: 'wrong' })).status, 401);
  const login = await post('/auth/login', null, { email: user.email, password });
  assert.equal(login.status, 200);
  const second = await connect(login.data.token);
  const update = await api('/auth/me', { token, method: 'PATCH', body: { username: 'profile', avatarUrl: null, displayName: 'Gu\u0308l' } });
  assert.equal(update.data.username, 'profile');
  assert.equal(update.data.displayName, 'Gül');
  const legacyUpdate = await api('/auth/me', { token, method: 'PATCH', body: { username: 'profile', avatarUrl: null } });
  assert.equal(legacyUpdate.data.displayName, 'Gül');
  assert.equal((await api('/auth/me', { token, method: 'PATCH', body: { username: 'profile', avatarUrl: null, displayName: '<ad>' } })).status, 422);
  const clearName = await api('/auth/me', { token, method: 'PATCH', body: { username: 'profile', avatarUrl: null, displayName: null } });
  assert.equal(clearName.data.displayName, null);
  assert.equal((await api('/auth/me', { token, origin: 'https://wrong.example.test' })).status, 403);
  const revoked = event(second, 'disconnect');
  const replacement = 'NewPassword2026';
  assert.equal((await post('/auth/password', token, { currentPassword: password, newPassword: replacement })).status, 204);
  await revoked;
  assert.equal((await api('/auth/me', { token })).status, 401);
  const newSession = await post('/auth/login', null, { email: user.email, password: replacement });
  assert.equal(newSession.status, 200);
  assert.equal((await post('/auth/logout', newSession.data.token)).status, 204);
  assert.equal((await api('/auth/me', { token: newSession.data.token })).status, 401);
});

test('REST and sockets reject missing or expired credentials and close an expired connection', async () => {
  assert.equal((await api('/rooms')).status, 401);
  const anon = newSocket();
  const rejection = event(anon, 'connect_error');
  anon.connect();
  assert.equal((await rejection).data.code, 'UNAUTHORIZED');
  const { user } = await addUser('test_expiry');
  const exp = Math.ceil(Date.now() / 1000) + 1;
  const { rows: [record] } = await pool.query('INSERT INTO sessions (user_id, expires_at) VALUES ($1, to_timestamp($2)) RETURNING id', [user.id, exp]);
  const token = tokens(secret).issue(user.id, record.id, exp);
  const client = await connect(token);
  const expired = event(client, 'error', (value) => value.code === 'UNAUTHORIZED');
  const disconnect = event(client, 'disconnect');
  await expired;
  await disconnect;
  assert.equal((await api('/rooms', { token })).status, 401);
});

test('public, private and DM memberships enforce authorization and revoke delivery on removal', async () => {
  const owner = await addUser('room_owner');
  const guest = await addUser('room_guest');
  const outsider = await addUser('room_other');
  const privateRoom = await addRoom(owner.token, 'Gizli', 'PRIVATE');
  const publicRoom = await addRoom(owner.token, 'Açık');
  const ownerSocket = await connect(owner.token);
  const guestSocket = await connect(guest.token);
  const outsiderSocket = await connect(outsider.token);
  await api('/auth/me', { token: guest.token, method: 'PATCH', body: { username: guest.user.username, avatarUrl: null, displayName: 'Gül' } });
  assert.equal((await api('/rooms/public', { token: guest.token })).data.some((room) => room.id === privateRoom), false);
  assert.equal((await post('/rooms/' + privateRoom + '/join', guest.token)).status, 403);
  assert.equal((await api('/rooms/' + privateRoom + '/messages', { token: guest.token })).status, 403);
  assert.equal((await emit(guestSocket, 'room:join', { roomId: privateRoom })).error.code, 'FORBIDDEN');
  assert.equal((await send(guestSocket, privateRoom, 'Reddedilir')).error.code, 'FORBIDDEN');
  assert.equal((await post('/rooms/' + publicRoom + '/join', outsider.token)).status, 200);
  const invited = event(guestSocket, 'room:member_joined', ({ roomId }) => roomId === privateRoom);
  assert.equal((await post('/rooms/' + privateRoom + '/invite', owner.token, { userId: guest.user.id })).status, 200);
  assert.equal((await invited).user.displayName, 'Gül');
  const inbox = [];
  outsiderSocket.on('message:new', (item) => inbox.push(item));
  const received = event(guestSocket, 'message:new', ({ roomId }) => roomId === privateRoom);
  assert.equal((await send(ownerSocket, privateRoom, 'Sadece oda üyeleri')).ok, true);
  assert.equal((await received).content, 'Sadece oda üyeleri');
  const removed = event(guestSocket, 'room:removed');
  assert.equal((await api('/rooms/' + privateRoom + '/members/' + guest.user.id, { token: owner.token, method: 'DELETE' })).status, 204);
  await removed;
  const revoked = [];
  guestSocket.on('message:new', (item) => revoked.push(item));
  assert.equal((await send(ownerSocket, privateRoom, 'Üyelik kaldırıldı')).ok, true);
  await delay(80);
  assert.deepEqual(inbox, []);
  assert.deepEqual(revoked, []);
  assert.equal((await post('/rooms/' + publicRoom + '/leave', outsider.token)).status, 204);
  assert.equal((await api('/rooms/' + privateRoom, { token: owner.token, method: 'DELETE' })).status, 204);
  const [one, two] = await Promise.all([post('/dm/' + guest.user.id, owner.token), post('/dm/' + owner.user.id, guest.token)]);
  assert.ok(one.data.id);
  assert.equal(one.data.id, two.data.id);
  assert.equal(one.data.title, 'Gül');
  assert.equal((await api('/rooms/' + one.data.id + '/members', { token: owner.token })).data.find((user) => user.id === guest.user.id).displayName, 'Gül');
  assert.equal((await api('/rooms/' + one.data.id + '/members', { token: outsider.token })).status, 403);
  for (const socket of [ownerSocket, guestSocket, outsiderSocket]) socket.disconnect();
});

test('validates messages, deduplicates retries, checks ownership and paginates with stable cursors', async () => {
  const one = await addUser('message_one');
  const two = await addUser('message_two');
  const roomId = await addRoom(one.token, 'Tarihçe');
  assert.equal((await post('/rooms/' + roomId + '/join', two.token)).status, 200);
  const a = await connect(one.token);
  const b = await connect(two.token);
  for (const invalid of [' ', 'x'.repeat(2001)]) assert.equal((await send(a, roomId, invalid)).error.code, 'VALIDATION_ERROR');
  const clientId = randomUUID();
  const created = (await send(a, roomId, '<script>metin</script>', clientId)).data;
  const duplicate = (await send(a, roomId, 'Farklı metin', clientId)).data;
  assert.equal(duplicate.id, created.id);
  assert.equal(duplicate.content, '<script>metin</script>');
  assert.equal((await emit(b, 'message:edit', { messageId: created.id, content: 'İzin yok' })).error.code, 'FORBIDDEN');
  assert.equal((await emit(b, 'message:delete', { messageId: created.id })).error.code, 'FORBIDDEN');
  const edit = event(b, 'message:updated');
  assert.equal((await emit(a, 'message:edit', { messageId: created.id, content: 'Düzenlendi' })).ok, true);
  assert.equal((await edit).content, 'Düzenlendi');
  const deleted = event(b, 'message:deleted');
  assert.equal((await emit(a, 'message:delete', { messageId: created.id })).ok, true);
  assert.equal((await deleted).messageId, created.id);
  const path = '/rooms/' + roomId + '/messages';
  for (let i = 0; i < 9; i++) assert.equal((await send(a, roomId, 'Mesaj ' + i)).ok, true);
  assert.equal((await send(a, roomId, 'Sınır')).error.code, 'RATE_LIMIT');
  const latest = (await api(path + '?limit=4', { token: two.token })).data;
  const earlier = (await api(path + '?limit=4&before=' + latest.nextCursor, { token: two.token })).data;
  const earliest = (await api(path + '?limit=4&before=' + earlier.nextCursor, { token: two.token })).data;
  const rows = [...earliest.items, ...earlier.items, ...latest.items];
  assert.equal(rows.length, 11);
  assert.equal(new Set(rows.map((item) => item.id)).size, 11);
  assert.equal(rows.find((item) => item.id === created.id).content, null);
  assert.equal(earliest.nextCursor, null);
  assert.equal((await api(path + '?after=' + latest.items[0].id, { token: one.token })).data.items.length, 3);
  assert.equal((await api(path + '?from=' + latest.items[0].id, { token: one.token })).data.items.length, 4);
  a.disconnect();
  b.disconnect();
});

test('typing and multi-tab presence propagate, and reconnect retrieves missed messages', async () => {
  const one = await addUser('presence_one');
  const two = await addUser('presence_two');
  const roomId = await addRoom(one.token, 'Çevrimiçi');
  await post('/rooms/' + roomId + '/join', two.token);
  const observer = await connect(one.token);
  const online = event(observer, 'presence:update', ({ userId }) => userId === two.user.id);
  const first = await connect(two.token);
  const tab = await connect(two.token);
  assert.equal((await online).status, 'ONLINE');
  await api('/auth/me', { token: two.token, method: 'PATCH', body: { username: two.user.username, avatarUrl: null, displayName: 'Gül' } });
  const typing = event(observer, 'typing:update', ({ users }) => users.some(({ id }) => id === two.user.id));
  const idle = event(observer, 'typing:update', ({ users }) => users.length === 0);
  await emit(first, 'typing:start', { roomId });
  const [writer] = (await typing).users;
  assert.equal(writer.username, two.user.username);
  assert.equal(writer.displayName, 'Gül');
  await idle;
  first.disconnect();
  const membersPath = '/rooms/' + roomId + '/members';
  assert.equal((await api(membersPath, { token: one.token })).data.find((user) => user.id === two.user.id).status, 'ONLINE');
  const offline = event(observer, 'presence:update', ({ userId, status }) => userId === two.user.id && status === 'OFFLINE');
  tab.disconnect();
  assert.ok((await offline).lastSeen);
  const last = (await api('/rooms/' + roomId + '/messages', { token: two.token })).data.items.at(-1).id;
  await send(observer, roomId, 'Bağlantı koptuğunda gönderildi');
  const returning = await connect(two.token);
  assert.equal((await api('/rooms/' + roomId + '/messages?after=' + last, { token: two.token })).data.items[0].content, 'Bağlantı koptuğunda gönderildi');
  const delivery = event(returning, 'message:new');
  const recovered = event(observer, 'message:new');
  await send(returning, roomId, 'Yeniden bağlandı');
  assert.equal((await delivery).content, 'Yeniden bağlandı');
  assert.equal((await recovered).sender.displayName, 'Gül');
  observer.disconnect();
  returning.disconnect();
});
