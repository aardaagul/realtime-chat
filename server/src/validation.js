import { z } from 'zod';

export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const unauthorized = () => new AppError(401, 'UNAUTHORIZED', 'Oturum açman gerekiyor.');
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'Bu işlem için yetkin yok.');
export const missing = () => new AppError(404, 'NOT_FOUND', 'Kayıt bulunamadı.');
export const invalid = (message) => new AppError(422, 'VALIDATION_ERROR', message);

export function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) throw invalid(result.error.issues[0].message);
  return result.data;
}

export const roomId = z.uuid();
export const messageId = z.string().regex(/^[1-9][0-9]{0,18}$/).refine((id) => id.length < 19 || id <= '9223372036854775807');
export const username = z.string().trim().regex(/^[A-Za-z0-9_]{3,24}$/, 'Kullanıcı adı 3–24 harf, rakam veya alt çizgi içermeli.').toLowerCase();
export const email = z.email().max(254).toLowerCase();
export const password = z.string().min(12, 'Şifre en az 12 karakter olmalı.').max(128)
  .regex(/[a-z]/, 'Şifre küçük harf içermeli.').regex(/[A-Z]/, 'Şifre büyük harf içermeli.').regex(/[0-9]/, 'Şifre rakam içermeli.');
export const inputPassword = z.string().min(1).max(128);
export const content = z.string().trim().min(1, 'Mesaj boş olamaz.').max(2000, 'Mesaj en fazla 2000 karakter olabilir.');
export const avatarUrl = z.union([
  z.url({ protocol: /^https$/ }).max(2048).refine((value) => !new URL(value).username && !new URL(value).password),
  z.null()
]);

export function rateLimiter(limit, windowMs) {
  const buckets = new Map();
  const cleanup = setInterval(() => {
    for (const [key, bucket] of buckets) if (bucket.until <= Date.now()) buckets.delete(key);
  }, windowMs).unref();
  return {
    take(key, now = Date.now()) {
      let bucket = buckets.get(key);
      if (!bucket || bucket.until <= now) {
        bucket = { until: now + windowMs, count: 0 };
        buckets.set(key, bucket);
      }
      if (bucket.count >= limit) throw new AppError(429, 'RATE_LIMIT', 'Çok fazla istek gönderdin. Biraz bekleyip tekrar dene.');
      bucket.count++;
    },
    close: () => clearInterval(cleanup)
  };
}

export function publicError(error) {
  if (error instanceof AppError) return { status: error.status, code: error.code, message: error.message };
  if (error.code === '23505') return { status: 409, code: 'CONFLICT', message: 'Bu kullanıcı adı veya e-posta zaten kullanılıyor.' };
  if (error.type === 'entity.parse.failed' || error.status === 413) {
    return { status: 422, code: 'VALIDATION_ERROR', message: 'İstek gövdesi geçersiz.' };
  }
  console.error('Request failed', error.code ?? error.name);
  return { status: 500, code: 'INTERNAL_ERROR', message: 'İşlem tamamlanamadı.' };
}
