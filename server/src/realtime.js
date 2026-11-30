import { z } from 'zod';
import { channel, inbox, requireMember, roomTransaction } from './rooms.js';
import { parse, publicError } from './validation.js';

const roomPayload = z.object({ roomId: z.uuid() });
const typingIdle = 3000;
const typingThrottle = 2000;

export function createRealtime(pool, io) {
  const counts = new Map();
  const typing = new Map();

  function publishTyping(room) {
    const users = new Map();
    for (const entry of typing.get(room)?.values() ?? []) users.set(entry.user.id, entry.user);
    io.to(channel(room)).emit('typing:update', { roomId: room, users: [...users.values()] });
  }

  function clearTyping(room, userId, socketId) {
    const entries = typing.get(room);
    if (!entries) return;
    let changed = false;
    for (const [id, entry] of entries) {
      if ((userId && userId !== entry.user.id) || (socketId && socketId !== id)) continue;
      clearTimeout(entry.timer);
      entries.delete(id);
      changed = true;
    }
    if (!entries.size) typing.delete(room);
    if (changed) publishTyping(room);
  }

  function startTyping(socket, room, user) {
    let entries = typing.get(room);
    if (!entries) {
      entries = new Map();
      typing.set(room, entries);
    }
    const previous = entries.get(socket.id);
    if (previous && Date.now() - previous.updated < typingThrottle) return;
    clearTimeout(previous?.timer);
    entries.set(socket.id, {
      user, updated: Date.now(),
      timer: setTimeout(() => clearTyping(room, null, socket.id), typingIdle).unref()
    });
    if (!previous) publishTyping(room);
  }

  async function announce(userId, status, lastSeen = null) {
    const { rows } = await pool.query('SELECT room_id FROM room_members WHERE user_id = $1', [userId]);
    if ((status === 'ONLINE') !== counts.has(userId)) return;
    io.to([...rows.map((row) => channel(row.room_id)), inbox(userId)]).emit('presence:update', { userId, status, lastSeen });
  }

  function errorLog(error) {
    console.error('Socket lifecycle failed', error.code ?? error.name);
  }

  function attach(auth, messages) {
    io.use(async (socket, next) => {
      try {
        const claims = await auth.authenticate(socket.handshake.auth?.token);
        socket.data.claims = claims;
        next();
      } catch (error) {
        const { code, message } = publicError(error);
        const rejection = new Error(message);
        rejection.data = { code };
        next(rejection);
      }
    });

    io.on('connection', (socket) => {
      const { sub: userId, exp, jti } = socket.data.claims;
      void socket.join([inbox(userId), 'session:' + jti]);
      const number = counts.get(userId) ?? 0;
      counts.set(userId, number + 1);
      const expiry = setTimeout(() => {
        socket.emit('error', { code: 'UNAUTHORIZED', message: 'Oturum süren doldu.' });
        socket.disconnect(true);
      }, Math.max(0, exp * 1000 - Date.now())).unref();

      const subscribe = (room) => roomTransaction(pool, room, async (db) => {
        await requireMember(db, room, userId);
        if (socket.connected) await socket.join(channel(room));
      });

      const ready = (async () => {
        const { rows } = await pool.query('SELECT room_id FROM room_members WHERE user_id = $1', [userId]);
        for (const { room_id: room } of rows) {
          try {
            await subscribe(room);
          } catch (error) {
            if (error.status !== 403) throw error;
          }
        }
        if (!number) await announce(userId, 'ONLINE');
        if (socket.connected) socket.emit('session:ready');
      })();
      ready.catch((error) => {
        errorLog(error);
        socket.disconnect(true);
      });

      function handle(event, run) {
        socket.on(event, async (data, ack) => {
          try {
            await ready;
            await auth.authenticate(socket.handshake.auth.token);
            if (!socket.connected) return;
            const response = await run(data);
            if (typeof ack === 'function') ack({ ok: true, data: response });
          } catch (error) {
            const { code, message } = publicError(error);
            socket.emit('error', { code, message });
            if (typeof ack === 'function') ack({ ok: false, error: { code, message } });
            if (code === 'UNAUTHORIZED') socket.disconnect(true);
          }
        });
      }

      handle('room:join', (data) => subscribe(parse(roomPayload, data).roomId));
      handle('room:leave', async (data) => {
        const { roomId } = parse(roomPayload, data);
        clearTyping(roomId, null, socket.id);
        await socket.leave(channel(roomId));
      });
      handle('message:send', (data) => messages.send(userId, data));
      handle('message:edit', (data) => messages.edit(userId, data));
      handle('message:delete', (data) => messages.remove(userId, data));
      handle('typing:start', (data) => {
        const { roomId } = parse(roomPayload, data);
        return roomTransaction(pool, roomId, async (db) => {
          await requireMember(db, roomId, userId);
          const { rows: [user] } = await db.query('SELECT id, username, display_name AS "displayName" FROM users WHERE id = $1', [userId]);
          if (user && socket.connected && socket.rooms.has(channel(roomId))) startTyping(socket, roomId, user);
        });
      });
      handle('typing:stop', (data) => clearTyping(parse(roomPayload, data).roomId, null, socket.id));

      socket.once('disconnect', () => {
        clearTimeout(expiry);
        for (const room of typing.keys()) clearTyping(room, null, socket.id);
        const number = counts.get(userId) ?? 1;
        if (number > 1) {
          counts.set(userId, number - 1);
          return;
        }
        counts.delete(userId);
        const now = new Date();
        pool.query('UPDATE users SET last_seen = GREATEST(last_seen, $2) WHERE id = $1', [userId, now])
          .then(() => announce(userId, 'OFFLINE', now)).catch(errorLog);
      });
    });
  }

  return { attach, clearTyping, isOnline: (userId) => counts.has(userId) };
}
