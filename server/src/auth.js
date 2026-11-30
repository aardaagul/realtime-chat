import { argon2, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { transaction } from './db.js';
import { AppError, avatarUrl, email, inputPassword, parse, password, roomId, unauthorized, username } from './validation.js';

const derive = promisify(argon2);
const accessSeconds = 30 * 60;
const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
const claimsSchema = z.object({ sub: roomId, jti: roomId, exp: z.int(), iss: z.literal('realtime-chat') });
const credentials = z.object({ email, password: inputPassword });
const registration = credentials.extend({ username, password });
const displayName = z.string().trim().transform((name) => name.normalize('NFC'))
  .pipe(z.string().min(1).max(40).regex(/^[\p{L}\p{M}\p{N} .'-]+$/u, 'Görünen ad harf, rakam, boşluk veya adlarda kullanılan noktalama içerebilir.'));
const profile = z.object({ username, avatarUrl, displayName: displayName.nullable().optional() });
const changePassword = z.object({ currentPassword: inputPassword, newPassword: password });
export const publicUserFields = 'id, username, display_name AS "displayName", avatar_url AS "avatarUrl", last_seen AS "lastSeen"';
const ownUserFields = publicUserFields + ', email, created_at AS "createdAt", updated_at AS "updatedAt"';

async function passwordKey(password, salt) {
  return derive('argon2id', {
    message: Buffer.from(password), nonce: salt, memory: 19456, passes: 2, parallelism: 1, tagLength: 32
  });
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await passwordKey(password, salt)).toString('hex');
}

export async function verifyPassword(password, hash) {
  const [salt, key] = (hash ?? '0'.repeat(32) + ':' + '0'.repeat(64)).split(':');
  const valid = timingSafeEqual(await passwordKey(password, Buffer.from(salt, 'hex')), Buffer.from(key, 'hex'));
  return Boolean(hash) && valid;
}

export function tokens(secret) {
  const sign = (data) => createHmac('sha256', secret).update(data).digest('base64url');
  return {
    issue(sub, jti, exp) {
      const payload = Buffer.from(JSON.stringify({ sub, jti, exp, iss: 'realtime-chat' })).toString('base64url');
      return [header, payload, sign(header + '.' + payload)].join('.');
    },
    read(value, now = Date.now()) {
      if (typeof value !== 'string' || value.length > 1024) throw unauthorized();
      const parts = value.split('.');
      if (parts.length !== 3 || parts[0] !== header || !/^[A-Za-z0-9_-]+$/.test(parts[1])) throw unauthorized();
      const expected = Buffer.from(sign(parts[0] + '.' + parts[1]));
      const actual = Buffer.from(parts[2]);
      if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) throw unauthorized();
      try {
        const claims = claimsSchema.parse(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
        if (claims.exp * 1000 <= now) throw unauthorized();
        return claims;
      } catch {
        throw unauthorized();
      }
    }
  };
}

export function createAuth(pool, secret) {
  const jwt = tokens(secret);

  async function session(db, user) {
    await db.query('DELETE FROM sessions WHERE expires_at <= now()');
    const exp = Math.floor(Date.now() / 1000) + accessSeconds;
    const { rows: [record] } = await db.query(
      'INSERT INTO sessions (user_id, expires_at) VALUES ($1, to_timestamp($2)) RETURNING id', [user.id, exp]);
    return { user, token: jwt.issue(user.id, record.id, exp), expiresAt: new Date(exp * 1000).toISOString() };
  }

  return {
    async authenticate(token) {
      const claims = jwt.read(token);
      const { rowCount } = await pool.query(
        'SELECT 1 FROM sessions WHERE id = $1 AND user_id = $2 AND expires_at > now()', [claims.jti, claims.sub]);
      if (!rowCount) throw unauthorized();
      return claims;
    },
    async register(input) {
      const data = parse(registration, input);
      const hash = await hashPassword(data.password);
      return transaction(pool, async (db) => {
        const { rows: [user] } = await db.query(
          'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING ' + ownUserFields,
          [data.username, data.email, hash]);
        return session(db, user);
      });
    },
    async login(input) {
      const data = parse(credentials, input);
      const { rows: [user] } = await pool.query('SELECT ' + ownUserFields + ', password_hash FROM users WHERE email = $1', [data.email]);
      if (!await verifyPassword(data.password, user?.password_hash)) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'E-posta veya şifre yanlış.');
      }
      const { password_hash: hash, ...details } = user;
      return transaction(pool, async (db) => {
        const { rowCount } = await db.query('SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 FOR UPDATE', [details.id, hash]);
        if (!rowCount) throw unauthorized();
        return session(db, details);
      });
    },
    logout: (claims) => pool.query('DELETE FROM sessions WHERE id = $1', [claims.jti]),
    async me(userId) {
      const { rows: [user] } = await pool.query('SELECT ' + ownUserFields + ' FROM users WHERE id = $1', [userId]);
      if (!user) throw unauthorized();
      return user;
    },
    async update(userId, input) {
      const data = parse(profile, input);
      const { rows: [user] } = await pool.query(
        'UPDATE users SET username = $2, avatar_url = $3, display_name = CASE WHEN $4 THEN $5 ELSE display_name END, updated_at = now() WHERE id = $1 RETURNING ' + ownUserFields,
        [userId, data.username, data.avatarUrl, data.displayName !== undefined, data.displayName ?? null]);
      return user;
    },
    async changePassword(userId, input) {
      const data = parse(changePassword, input);
      const { rows: [user] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
      if (!await verifyPassword(data.currentPassword, user?.password_hash)) {
        throw new AppError(422, 'INVALID_PASSWORD', 'Mevcut şifre yanlış.');
      }
      const hash = await hashPassword(data.newPassword);
      await transaction(pool, async (db) => {
        const { rowCount } = await db.query(
          'UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1 AND password_hash = $3',
          [userId, hash, user.password_hash]);
        if (!rowCount) throw unauthorized();
        await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      });
    }
  };
}
