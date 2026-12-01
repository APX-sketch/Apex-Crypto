// lib/otpDb.js — fail-closed, transactional OTP + account attempt limits.
// Lock order: login_blocks first, otp_codes second. No in-memory fallback.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { OTP_TTL_MS, LOCK_HOURS } from './loginGuard.js';
export { OTP_TTL_MS, LOCK_HOURS };

const schemas = new WeakMap();
function unavailable() { const e = new Error('otp_storage_unavailable'); e.code = 'OTP_STORAGE_UNAVAILABLE'; return e; }
function keyOf(value) {
  const k = String(value == null ? '' : value).trim().toLowerCase();
  if (!k || k.length > 190) throw new Error('bad_otp_key');
  return k;
}
export async function ensureOtpSchema(pool) {
  if (schemas.has(pool)) return schemas.get(pool);
  const promise = (async () => {
    try {
      await pool.query('CREATE TABLE IF NOT EXISTS otp_codes (' +
        'scope VARCHAR(24) NOT NULL, k VARCHAR(190) NOT NULL, code_hash CHAR(64) NOT NULL, ' +
        'expires_at BIGINT NOT NULL, tries INT NOT NULL DEFAULT 0, meta TEXT NULL, created_at BIGINT NOT NULL, ' +
        'PRIMARY KEY (scope, k), KEY idx_exp (expires_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
      await pool.query('CREATE TABLE IF NOT EXISTS login_blocks (' +
        'email VARCHAR(190) NOT NULL, fails INT NOT NULL DEFAULT 0, codes INT NOT NULL DEFAULT 0, ' +
        'lock_until BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL DEFAULT 0, ' +
        'PRIMARY KEY (email)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
      return true;
    } catch (e) { throw unavailable(); }
  })();
  schemas.set(pool, promise);
  try { return await promise; } catch (e) { schemas.delete(pool); throw e; }
}
async function transaction(pool, fn) {
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result; // Never grant success before durable commit.
  } catch (e) {
    if (conn) { try { await conn.rollback(); } catch (_) { conn.destroy(); conn = null; } }
    if (e.code === 'OTP_STORAGE_UNAVAILABLE') throw e;
    throw unavailable();
  } finally { if (conn) conn.release(); }
}
function parseMeta(value) {
  const obj = value == null || value === '' ? {} : JSON.parse(value);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw unavailable();
  return obj;
}
function lockResult(r) {
  const retryAfterSec = Math.max(0, Math.ceil((r.lock_until - Date.now()) / 1000));
  return retryAfterSec ? { locked: true, error: 'locked_24h', retryAfterSec, triesLeft: 0, codesLeft: 0 } : null;
}

export class DbLoginGuard {
  constructor({ pool, lockMs = LOCK_HOURS * 3600000 } = {}) {
    if (!pool || !Number.isSafeInteger(lockMs) || lockMs <= 0) throw new Error('bad_guard_options');
    this.pool = pool; this.lockMs = lockMs;
  }
  async _write(conn, r) {
    await conn.query('UPDATE login_blocks SET fails = ?, codes = ?, lock_until = ?, updated_at = ? WHERE email = ?',
      [r.fails, r.codes, r.lock_until, Date.now(), r.key]);
  }
  async _withRow(email, fn) {
    const key = keyOf(email);
    await ensureOtpSchema(this.pool);
    return transaction(this.pool, async conn => {
      // UPSERT creates a lockable row even for a new email; never overwrite counters.
      await conn.query('INSERT INTO login_blocks (email, fails, codes, lock_until, updated_at) VALUES (?, 0, 0, 0, ?) ON DUPLICATE KEY UPDATE email = VALUES(email)', [key, Date.now()]);
      const [rows] = await conn.query('SELECT fails, codes, lock_until FROM login_blocks WHERE email = ? FOR UPDATE', [key]);
      if (!rows || !rows[0]) throw unavailable();
      const r = { key, fails: Number(rows[0].fails), codes: Number(rows[0].codes), lock_until: Number(rows[0].lock_until) };
      if (![r.fails, r.codes, r.lock_until].every(Number.isSafeInteger) || r.fails < 0 || r.fails > 2 || r.codes < 0 || r.codes > 2 || r.lock_until < 0) throw unavailable();
      if (r.lock_until && Date.now() >= r.lock_until) {
        r.fails = 0; r.codes = 0; r.lock_until = 0; await this._write(conn, r);
      }
      return fn(conn, r);
    });
  }
  async _fail(conn, r) {
    const locked = lockResult(r); if (locked) return locked;
    r.codes += 1;
    let result;
    if (r.codes < 3) result = { triesLeft: 3 - r.codes, codesLeft: 3 - r.fails };
    else {
      r.codes = 0; r.fails += 1;
      if (r.fails >= 3) {
        r.fails = 0; r.lock_until = Date.now() + this.lockMs;
        result = lockResult(r);
      } else result = { needNewCode: true, triesLeft: 0, codesLeft: 3 - r.fails };
    }
    await this._write(conn, r); return result;
  }
  async lockedFor(email) { return this._withRow(email, async (_, r) => (lockResult(r) || {}).retryAfterSec || 0); }
  // Resends must NOT clear locks or partially used attempt budgets.
  async beginCode(email) { return this._withRow(email, async (_, r) => lockResult(r) || { triesLeft: 3 - r.codes, codesLeft: 3 - r.fails }); }
  async fail(email) { return this._withRow(email, (conn, r) => this._fail(conn, r)); }
  async success(email) {
    return this._withRow(email, async (conn, r) => {
      const locked = lockResult(r); if (locked) return locked;
      r.fails = 0; r.codes = 0; await this._write(conn, r); return { ok: true };
    });
  }
}

export class DbOtpStore {
  constructor({ pool, scope = 'login', ttlMs = 59000, maxTries = 3, hashSecret = process.env.OTP_HASH_SECRET || process.env.SESSION_SECRET, guard = null } = {}) {
    if (!pool || !/^[a-z0-9_]{1,24}$/.test(scope) || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(maxTries) || maxTries < 1) throw new Error('bad_otp_options');
    if (typeof hashSecret !== 'string' || Buffer.byteLength(hashSecret) < 32) throw new Error('otp_hash_secret_required');
    if (guard && (guard.pool !== pool || scope !== 'login' || maxTries !== 3)) throw new Error('bad_otp_guard');
    this.pool = pool; this.scope = scope; this.ttl = ttlMs; this.max = maxTries;
    this.secret = hashSecret; this.guard = guard; this.durable = true;
  }
  _hash(k, code) { return createHmac('sha256', this.secret).update(JSON.stringify(['apex-otp-v2', this.scope, k, String(code)])).digest('hex'); }
  async _tx(k, fn) {
    if (this.guard) return this.guard._withRow(k, fn);
    await ensureOtpSchema(this.pool);
    return transaction(this.pool, conn => fn(conn, null));
  }
  async issue(key, meta = {}) {
    const k = keyOf(key), serialized = JSON.stringify(meta || {});
    if (Buffer.byteLength(serialized) > 16000) throw new Error('otp_meta_too_large');
    parseMeta(serialized);
    return this._tx(k, async (conn, r) => {
      if (r && lockResult(r)) return { ok: false, ...lockResult(r) };
      const code = String(randomInt(100000, 1000000)), now = Date.now();
      await conn.query('INSERT INTO otp_codes (scope, k, code_hash, expires_at, tries, meta, created_at) ' +
        'VALUES (?, ?, ?, ?, 0, ?, ?) ON DUPLICATE KEY UPDATE code_hash = VALUES(code_hash), ' +
        'expires_at = VALUES(expires_at), tries = 0, meta = VALUES(meta), created_at = VALUES(created_at)',
        [this.scope, k, this._hash(k, code), now + this.ttl, serialized, now]);
      return { code, expiresInSec: Math.ceil(this.ttl / 1000) };
    });
  }
  async verify(key, code) {
    const k = keyOf(key), c = String(code == null ? '' : code).trim();
    return this._tx(k, async (conn, guardRow) => {
      if (guardRow && lockResult(guardRow)) return { ok: false, ...lockResult(guardRow) };
      const [rows] = await conn.query('SELECT code_hash, expires_at, tries, meta FROM otp_codes WHERE scope = ? AND k = ? FOR UPDATE', [this.scope, k]);
      const row = rows && rows[0];
      if (!row) return { ok: false, error: 'otp_required' };
      const exp = Number(row.expires_at), tries = Number(row.tries);
      if (!Number.isSafeInteger(exp) || !Number.isSafeInteger(tries) || tries < 0 || !/^[a-f0-9]{64}$/.test(String(row.code_hash))) throw unavailable();
      if (Date.now() >= exp) {
        await conn.query('DELETE FROM otp_codes WHERE scope = ? AND k = ?', [this.scope, k]);
        return { ok: false, error: 'otp_expired' };
      }
      if (tries >= this.max) return { ok: false, error: 'otp_locked', triesLeft: 0, needNewCode: true };
      if (!/^[0-9]{6}$/.test(c) || !timingSafeEqual(Buffer.from(this._hash(k, c), 'hex'), Buffer.from(row.code_hash, 'hex'))) {
        const g = guardRow ? await this.guard._fail(conn, guardRow) : {};
        const exhausted = tries + 1 >= this.max || g.needNewCode || g.locked;
        await conn.query('UPDATE otp_codes SET tries = ? WHERE scope = ? AND k = ?', [exhausted ? this.max : tries + 1, this.scope, k]);
        return { ok: false, error: exhausted ? 'otp_locked' : 'otp_invalid', triesLeft: Math.max(0, this.max - tries - 1), ...g, ...(exhausted ? { needNewCode: true, triesLeft: 0 } : {}) };
      }
      const meta = parseMeta(row.meta);
      const [deleted] = await conn.query('DELETE FROM otp_codes WHERE scope = ? AND k = ?', [this.scope, k]);
      if (deleted.affectedRows !== 1) throw unavailable();
      if (guardRow) { guardRow.fails = 0; guardRow.codes = 0; await this.guard._write(conn, guardRow); }
      return { ok: true, meta };
    });
  }
  async peek(key) {
    const k = keyOf(key);
    return this._tx(k, async conn => {
      const [rows] = await conn.query('SELECT code_hash, expires_at, tries, meta FROM otp_codes WHERE scope = ? AND k = ?', [this.scope, k]);
      const r = rows && rows[0];
      return r ? { exp: Number(r.expires_at), tries: Number(r.tries), meta: parseMeta(r.meta), code: null } : null;
    });
  }
  async clear(key) {
    const k = keyOf(key);
    return this._tx(k, conn => conn.query('DELETE FROM otp_codes WHERE scope = ? AND k = ?', [this.scope, k]));
  }
}
