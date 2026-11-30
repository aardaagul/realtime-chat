import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { createAuth } from './auth.js';
import { createMessages } from './messages.js';
import { createRealtime } from './realtime.js';
import { createRooms, inbox } from './rooms.js';
import { AppError, missing, parse, publicError, rateLimiter, roomId } from './validation.js';

export function createApp({ pool, secret, origins = [] }) {
  const app = express();
  const server = createServer(app);
  const allowed = (origin) => !origin || origins.includes(origin);
  const io = new Server(server, {
    cors: { origin: origins },
    allowRequest: (request, result) => result(null, allowed(request.headers.origin)),
    maxHttpBufferSize: 16000
  });
  const auth = createAuth(pool, secret);
  const authRate = rateLimiter(20, 60000);
  const realtime = createRealtime(pool, io);
  const rooms = createRooms(pool, io, realtime.isOnline, realtime.clearTyping);
  const messages = createMessages(pool, io);
  realtime.attach(auth, messages);

  app.disable('x-powered-by');
  app.use('/api', (req, res, next) => {
    const origin = req.get('Origin');
    if (!allowed(origin)) return next(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Bu bağlantı kaynağına izin verilmiyor.'));
    res.vary('Origin');
    res.set('Cache-Control', 'no-store');
    if (origin) res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS'
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use('/api', express.json({ limit: '16kb' }));
  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.post('/api/auth/register', async (req, res) => {
    authRate.take(req.ip);
    res.status(201).json(await auth.register(req.body));
  });
  app.post('/api/auth/login', async (req, res) => {
    authRate.take(req.ip);
    res.json(await auth.login(req.body));
  });
  app.use('/api', async (req, _res, next) => {
    req.claims = await auth.authenticate(/^Bearer (\S+)$/.exec(req.get('Authorization') ?? '')?.[1]);
    next();
  });
  app.post('/api/auth/logout', async (req, res) => {
    await auth.logout(req.claims);
    io.in('session:' + req.claims.jti).disconnectSockets(true);
    res.sendStatus(204);
  });
  app.get('/api/auth/me', async (req, res) => res.json(await auth.me(req.claims.sub)));
  app.patch('/api/auth/me', async (req, res) => {
    const user = await auth.update(req.claims.sub, req.body);
    const { rows } = await pool.query('SELECT room_id FROM room_members WHERE user_id = $1', [user.id]);
    io.to(rows.map(({ room_id }) => 'room:' + room_id)).emit('room:profile_changed', { userId: user.id });
    res.json(user);
  });
  app.post('/api/auth/password', async (req, res) => {
    await auth.changePassword(req.claims.sub, req.body);
    const sockets = await io.in(inbox(req.claims.sub)).fetchSockets();
    for (const socket of sockets) {
      try {
        await auth.authenticate(socket.handshake.auth.token);
      } catch {
        socket.emit('error', { code: 'UNAUTHORIZED', message: 'Şifren değişti. Yeniden giriş yap.' });
        socket.disconnect(true);
      }
    }
    res.sendStatus(204);
  });

  const room = (req) => parse(roomId, req.params.id);
  const target = (req) => parse(roomId, req.params.userId);
  app.get('/api/rooms', async (req, res) => res.json(await rooms.list(req.claims.sub)));
  app.get('/api/rooms/public', async (req, res) => res.json(await rooms.publicRooms(req.claims.sub, req.query.q)));
  app.post('/api/rooms', async (req, res) => res.status(201).json(await rooms.create(req.claims.sub, req.body)));
  app.get('/api/rooms/:id', async (req, res) => res.json(await rooms.get(req.claims.sub, room(req))));
  app.delete('/api/rooms/:id', async (req, res) => {
    await rooms.destroy(req.claims.sub, room(req));
    res.sendStatus(204);
  });
  app.post('/api/rooms/:id/join', async (req, res) => res.json(await rooms.join(req.claims.sub, room(req))));
  app.post('/api/rooms/:id/leave', async (req, res) => {
    await rooms.removeMember(req.claims.sub, room(req));
    res.sendStatus(204);
  });
  app.post('/api/rooms/:id/invite', async (req, res) => res.json(await rooms.join(req.claims.sub, room(req), req.body ?? {})));
  app.get('/api/rooms/:id/members', async (req, res) => res.json(await rooms.members(req.claims.sub, room(req))));
  app.delete('/api/rooms/:id/members/:userId', async (req, res) => {
    await rooms.removeMember(req.claims.sub, room(req), target(req));
    res.sendStatus(204);
  });
  app.get('/api/rooms/:id/messages', async (req, res) => res.json(await messages.history(req.claims.sub, room(req), req.query)));
  app.post('/api/dm/:userId', async (req, res) => res.json(await rooms.dm(req.claims.sub, target(req))));
  app.get('/api/users/search', async (req, res) => res.json(await rooms.search(req.claims.sub, req.query.q)));
  app.use('/api', (_req, _res, next) => next(missing()));
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    });
    next();
  });
  app.use(express.static(fileURLToPath(new URL('../../dist/', import.meta.url))));
  app.use((error, _req, res, _next) => {
    const { status, code, message } = publicError(error);
    res.status(status).json({ code, message });
  });

  return {
    server,
    async close() {
      authRate.close();
      messages.close();
      await io.close();
    }
  };
}
