import { z } from 'zod';
import { publicUserFields } from './auth.js';
import { transaction } from './db.js';
import { AppError, forbidden, invalid, missing, parse, roomId } from './validation.js';

const creation = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).default(''),
  kind: z.enum(['PUBLIC', 'PRIVATE'])
});
const roomFields = 'r.id, r.name, r.description, r.kind, r.created_at AS "createdAt"';
export const channel = (id) => 'room:' + id;
export const inbox = (id) => 'user:' + id;

export async function requireMember(db, room, user) {
  const { rows: [membership] } = await db.query('SELECT role FROM room_members WHERE room_id = $1 AND user_id = $2', [room, user]);
  if (!membership) throw forbidden();
  return membership.role;
}

export function roomTransaction(pool, room, run) {
  return transaction(pool, async (db) => {
    // Follow the same lock order for membership changes and message writes.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 17))', [room]);
    return run(db);
  });
}

export function createRooms(pool, io, isOnline, clearTyping) {
  async function roomDetails(db, user, id) {
    const { rows: [room] } = await db.query(`
      SELECT ${roomFields}, m.role, COALESCE(peer.display_name, peer.username, r.name) AS title
      FROM room_members m JOIN rooms r ON r.id = m.room_id
      LEFT JOIN users peer ON peer.id = CASE WHEN r.dm_a = m.user_id THEN r.dm_b ELSE r.dm_a END
      WHERE m.user_id = $1 AND r.id = $2`, [user, id]);
    if (!room) throw forbidden();
    return room;
  }

  async function addMember(db, room, user) {
    const inserted = await db.query(
      "INSERT INTO room_members VALUES ($1, $2, 'MEMBER') ON CONFLICT DO NOTHING", [room, user.id]);
    if (!inserted.rowCount) return null;
    const { rows: [message] } = await db.query(`
      INSERT INTO messages (room_id, content, type) VALUES ($1, $2, 'SYSTEM')
      RETURNING id, room_id AS "roomId", content, type, created_at AS "createdAt"`,
      [room, (user.displayName || user.username) + ' odaya katıldı.']);
    return message;
  }

  function memberAdded(room, user, message) {
    if (!message) return;
    io.in(inbox(user.id)).socketsJoin(channel(room));
    io.to(channel(room)).emit('room:member_joined', { roomId: room, user: { ...user, status: isOnline(user.id) ? 'ONLINE' : 'OFFLINE' } });
    io.to(channel(room)).emit('message:new', message);
    io.to(inbox(user.id)).emit('room:changed', { roomId: room });
  }

  return {
    async list(user) {
      const { rows } = await pool.query(`
        SELECT ${roomFields}, m.role, COALESCE(peer.display_name, peer.username, r.name) AS title
        FROM room_members m JOIN rooms r ON r.id = m.room_id
        LEFT JOIN users peer ON peer.id = CASE WHEN r.dm_a = m.user_id THEN r.dm_b ELSE r.dm_a END
        WHERE m.user_id = $1 ORDER BY r.created_at DESC, r.id`, [user]);
      return rows;
    },
    async publicRooms(user, query) {
      const term = parse(z.string().trim().max(60), query ?? '');
      const { rows } = await pool.query(`
        SELECT ${roomFields}, m.role, r.name AS title FROM rooms r
        LEFT JOIN room_members m ON m.room_id = r.id AND m.user_id = $1
        WHERE r.kind = 'PUBLIC' AND strpos(lower(r.name), lower($2)) > 0
        ORDER BY r.name, r.id LIMIT 100`, [user, term]);
      return rows;
    },
    async create(user, input) {
      const data = parse(creation, input);
      const result = await transaction(pool, async (db) => {
        const { rows: [room] } = await db.query(
          'INSERT INTO rooms (name, description, kind) VALUES ($1, $2, $3) RETURNING id',
          [data.name, data.description, data.kind]);
        await db.query("INSERT INTO room_members VALUES ($1, $2, 'OWNER')", [room.id, user]);
        return roomDetails(db, user, room.id);
      });
      io.in(inbox(user)).socketsJoin(channel(result.id));
      io.to(inbox(user)).emit('room:changed', { roomId: result.id });
      return result;
    },
    get: (user, room) => roomDetails(pool, user, room),
    async members(user, room) {
      const { rows } = await pool.query(`
        SELECT u.id, u.username, u.display_name AS "displayName", u.avatar_url AS "avatarUrl", u.last_seen AS "lastSeen", m.role
        FROM room_members m JOIN users u ON u.id = m.user_id
        WHERE m.room_id = $1 AND EXISTS (SELECT 1 FROM room_members WHERE room_id = $1 AND user_id = $2)
        ORDER BY (m.role = 'OWNER') DESC, u.username`, [room, user]);
      if (!rows.length) throw forbidden();
      return rows.map((member) => ({ ...member, status: isOnline(member.id) ? 'ONLINE' : 'OFFLINE' }));
    },
    async join(userId, room, invitation) {
      const target = invitation === undefined ? userId : parse(z.object({ userId: roomId }), invitation).userId;
      const { user, message, details } = await roomTransaction(pool, room, async (db) => {
        const { rows: [record] } = await db.query('SELECT kind FROM rooms WHERE id = $1', [room]);
        if (!record || record.kind === 'DM') throw forbidden();
        if (invitation === undefined && record.kind !== 'PUBLIC') throw forbidden();
        if (invitation !== undefined && await requireMember(db, room, userId) !== 'OWNER') throw forbidden();
        const { rows: [user] } = await db.query('SELECT ' + publicUserFields + ' FROM users WHERE id = $1', [target]);
        if (!user) throw missing();
        const message = await addMember(db, room, user);
        return { user, message, details: await roomDetails(db, userId, room) };
      });
      memberAdded(room, user, message);
      return details;
    },
    async removeMember(user, room, target = user) {
      await roomTransaction(pool, room, async (db) => {
        const role = await requireMember(db, room, user);
        const { rows: [record] } = await db.query('SELECT kind FROM rooms WHERE id = $1', [room]);
        if (record.kind === 'DM' || (target !== user && role !== 'OWNER')) throw forbidden();
        const targetRole = await requireMember(db, room, target);
        if (targetRole === 'OWNER') throw new AppError(409, 'OWNER_CANNOT_LEAVE', 'Oda sahibi odayı silebilir.');
        await db.query('DELETE FROM room_members WHERE room_id = $1 AND user_id = $2', [room, target]);
      });
      io.in(inbox(target)).socketsLeave(channel(room));
      clearTyping(room, target);
      io.to(inbox(target)).emit('room:removed', { roomId: room });
      io.to(channel(room)).emit('room:member_left', { roomId: room, userId: target });
    },
    async destroy(user, room) {
      await roomTransaction(pool, room, async (db) => {
        if (await requireMember(db, room, user) !== 'OWNER') throw forbidden();
        await db.query('DELETE FROM rooms WHERE id = $1', [room]);
      });
      io.to(channel(room)).emit('room:removed', { roomId: room });
      io.in(channel(room)).socketsLeave(channel(room));
      clearTyping(room);
    },
    async dm(user, target) {
      if (user === target) throw invalid('Kendinle özel sohbet açamazsın.');
      const [a, b] = [user, target].sort();
      const room = await transaction(pool, async (db) => {
        const targetRecord = await db.query('SELECT 1 FROM users WHERE id = $1', [target]);
        if (!targetRecord.rowCount) throw missing();
        const { rows: [room] } = await db.query(`
          INSERT INTO rooms (name, kind, dm_a, dm_b) VALUES ('Özel sohbet', 'DM', $1, $2)
          ON CONFLICT (dm_a, dm_b) DO UPDATE SET dm_a = EXCLUDED.dm_a RETURNING id`, [a, b]);
        await db.query(`
          INSERT INTO room_members (room_id, user_id, role) VALUES ($1, $2, 'MEMBER'), ($1, $3, 'MEMBER')
          ON CONFLICT DO NOTHING`, [room.id, a, b]);
        return roomDetails(db, user, room.id);
      });
      io.in([inbox(a), inbox(b)]).socketsJoin(channel(room.id));
      io.to([inbox(a), inbox(b)]).emit('room:changed', { roomId: room.id });
      return room;
    },
    async search(user, query) {
      const term = parse(z.string().trim().min(1).max(24), query);
      const { rows } = await pool.query(
        'SELECT ' + publicUserFields + ' FROM users WHERE id <> $1 AND strpos(username, lower($2)) > 0 ORDER BY username LIMIT 20',
        [user, term]);
      return rows;
    }
  };
}
