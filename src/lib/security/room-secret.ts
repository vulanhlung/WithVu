import crypto from 'crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** Generates an unambiguous 6-character uppercase secret code (REQ-134). */
export function generateSecretCode(length = 6): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeSecretCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Hashes a secret code with scrypt + random 16-byte salt for server-side verification. */
export function hashSecretCode(plainCode: string): string {
  const normalized = normalizeSecretCode(plainCode);
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(normalized, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifySecretCode(plainCode: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const normalized = normalizeSecretCode(plainCode);
  const actualBuf = crypto.scryptSync(normalized, salt, 32);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function getEncryptionKey(): Buffer {
  const raw =
    process.env.ROOM_SECRET_ENCRYPTION_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    'with-vu-dev-fallback-key';
  return crypto.createHash('sha256').update(raw).digest();
}

/** Encrypts secret code with AES-256-GCM so only Admin can view/copy it later (REQ-134). */
export function encryptSecretCode(plainCode: string): string {
  const normalized = normalizeSecretCode(plainCode);
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecretCode(stored: string): string | null {
  try {
    const [ivHex, tagHex, dataHex] = stored.split(':');
    if (!ivHex || !tagHex || !dataHex) return null;
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * In-memory sliding-window rate limiter against temporary room code guessing (NFR-04):
 * Max 5 failed attempts per 60 seconds per (userId, roomId).
 */
const failedAttempts = new Map<string, number[]>();
const WINDOW_MS = 60_000;
const MAX_FAILED = 5;

export function isSecretAttemptRateLimited(userId: string, roomId: string): boolean {
  const key = `${userId}:${roomId}`;
  const now = Date.now();
  const recent = (failedAttempts.get(key) ?? []).filter((ts) => now - ts < WINDOW_MS);
  if (recent.length === 0) {
    failedAttempts.delete(key);
    return false;
  }
  failedAttempts.set(key, recent);
  return recent.length >= MAX_FAILED;
}

export function recordFailedSecretAttempt(userId: string, roomId: string): void {
  const key = `${userId}:${roomId}`;
  const now = Date.now();
  const recent = (failedAttempts.get(key) ?? []).filter((ts) => now - ts < WINDOW_MS);
  recent.push(now);
  failedAttempts.set(key, recent);
}

export function clearSecretAttempts(userId: string, roomId: string): void {
  failedAttempts.delete(`${userId}:${roomId}`);
}
