import { z } from 'zod';
import { channel, requireMember, roomTransaction } from './rooms.js';
import { content, forbidden, invalid, messageId, missing, parse, rateLimiter, roomId } from './validation.js';

const sendSchema = z.object({ roomId, content, clientId: z.uuid() });
const editSchema = z.object({ messageId, content });
const deleteSchema = z.object({ messageId });
const historySchema = z.object({
  limit: z.string().regex(/^[1-9][0-9]?$/).transform(Number).pipe(z.int().max(50)).optional(),
  before: messageId.optional(),
  after: messageId.optional(),
  from: messageId.optional()
}).refine(({ before, after, from }) => [before, after, from].filter(Boolean).length <= 1, 'Tek bir imleç kullan.');

const fields = `
  m.id, m.room_id AS "roomId", m.sender_id AS "senderId", m.client_id AS "clientId",
  CASE WHEN m.deleted_at IS NULL THEN m.content END AS content,
  m.type, m.created_at AS "createdAt", m.edited_at AS "editedAt", m.deleted_at AS "deletedAt",
  CASE WHEN u.id IS NOT NULL THEN json_build_object('id', u.id, 'username', u.username,
    'displayName', u.display_name, 'avatarUrl', u.avatar_url) END AS sender`;

async function load(db, id) {
  const { rows: [message] } = await db.query(
    `SELECT ${fields} FROM messages m LEFT JOIN users u ON u.id = m.sender_id WHERE m.id = $1`, [id]);
  return message;
}

export function createMessages(pool, io) {
  const rate = rateLimiter(10, 10000);

  async function mutate(user, id, newContent) {
    const { rows: [record] } = await pool.query('SELECT room_id FROM messages WHERE id = $1', [id]);
    if (!record) throw missing();
    const room = record.room_id;
    return roomTransaction(pool, room, async (db) => {
      await requireMember(db, room, user);
      const { rows: [message] } = await db.query('SELECT sender_id, deleted_at FROM messages WHERE id = $1', [id]);
      if (!message || message.deleted_at) throw missing();
      if (message.sender_id !== user) throw forbidden();
      if (newContent === undefined) {
        await db.query('UPDATE messages SET deleted_at = clock_timestamp() WHERE id = $1', [id]);
      } else {
        await db.query('UPDATE messages SET content = $2, edited_at = clock_timestamp() WHERE id = $1', [id, newContent]);
      }
      return load(db, id);
    });
  }

  return {
    close: rate.close,
    async history(user, room, input) {
      const { limit = 30, before, after, from } = parse(historySchema, input);
      return roomTransaction(pool, room, async (db) => {
        await requireMember(db, room, user);
        const cursor = before ?? after ?? from;
        if (cursor) {
          const { rowCount } = await db.query('SELECT 1 FROM messages WHERE room_id = $1 AND id = $2', [room, cursor]);
          if (!rowCount) throw invalid('Mesaj imleci bu odaya ait değil.');
        }
        const forward = Boolean(after || from);
        const order = forward ? 'ASC' : 'DESC';
        const filter = from ? '>=' : after ? '>' : '<';
        const { rows } = await db.query(`
          SELECT ${fields} FROM messages m LEFT JOIN users u ON u.id = m.sender_id
          WHERE m.room_id = $1 AND ($2::bigint IS NULL OR m.id ${filter} $2)
          ORDER BY m.id ${order} LIMIT $3`, [room, cursor ?? null, limit + 1]);
        const more = rows.length > limit;
        const page = rows.slice(0, limit);
        const nextCursor = more ? page.at(-1).id : null;
        return { items: forward ? page : page.reverse(), nextCursor };
      });
    },
    async send(user, input) {
      const data = parse(sendSchema, input);
      const { message, fresh } = await roomTransaction(pool, data.roomId, async (db) => {
        await requireMember(db, data.roomId, user);
        const { rows: [existing] } = await db.query(
          'SELECT id FROM messages WHERE room_id = $1 AND sender_id = $2 AND client_id = $3',
          [data.roomId, user, data.clientId]);
        if (existing) return { message: await load(db, existing.id), fresh: false };
        rate.take(user);
        const { rows: [record] } = await db.query(`
          INSERT INTO messages (room_id, sender_id, client_id, content, type, created_at)
          VALUES ($1, $2, $3, $4, 'TEXT', clock_timestamp()) RETURNING id`,
          [data.roomId, user, data.clientId, data.content]);
        return { message: await load(db, record.id), fresh: true };
      });
      if (fresh) io.to(channel(data.roomId)).emit('message:new', message);
      return message;
    },
    async edit(user, input) {
      const data = parse(editSchema, input);
      const message = await mutate(user, data.messageId, data.content);
      io.to(channel(message.roomId)).emit('message:updated', message);
      return message;
    },
    async remove(user, input) {
      const data = parse(deleteSchema, input);
      const message = await mutate(user, data.messageId);
      const deletion = { messageId: message.id, roomId: message.roomId, deletedAt: message.deletedAt };
      io.to(channel(message.roomId)).emit('message:deleted', deletion);
      return deletion;
    }
  };
}
