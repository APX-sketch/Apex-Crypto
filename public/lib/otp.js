// lib/otp.js — single-process OTP store. Never a fallback for DB failures.
import { randomInt, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

export class OtpStore {
  constructor({ ttlMs = 300000, maxTries = 5, maxEntries = 10000 } = {}) {
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(maxTries) || maxTries < 1 || !Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new Error('bad_otp_options');
    this.ttl = ttlMs; this.max = maxTries; this.capacity = maxEntries;
    this._m = new Map(); this._secret = randomBytes(32);
  }
  _key(key) {
    const k = String(key == null ? '' : key).trim().toLowerCase();
    if (!k || k.length > 190) throw new Error('bad_otp_key');
    return k;
  }
  _hash(k, code) { return createHmac('sha256', this._secret).update(JSON.stringify([k, String(code)])).digest(); }
  _gen() { return String(randomInt(100000, 1000000)); }
  issue(key, meta = {}) {
    const k = this._key(key), now = Date.now();
    for (const [id, r] of this._m) if (now >= r.exp) this._m.delete(id);
    if (!this._m.has(k) && this._m.size >= this.capacity) throw new Error('otp_capacity');
    const code = this._gen();
    this._m.set(k, { hash: this._hash(k, code), exp: now + this.ttl, tries: 0, meta: JSON.parse(JSON.stringify(meta || {})) });
    return { code, expiresInSec: Math.ceil(this.ttl / 1000) };
  }
  _validate(key, code, consume) {
    const k = this._key(key), r = this._m.get(k);
    if (!r) return { ok: false, error: 'otp_required' };
    if (Date.now() >= r.exp) { this._m.delete(k); return { ok: false, error: 'otp_expired' }; }
    if (r.tries >= this.max) return { ok: false, error: 'otp_locked', triesLeft: 0 };
    const c = String(code == null ? '' : code).trim();
    if (!/^[0-9]{6}$/.test(c) || !timingSafeEqual(this._hash(k, c), r.hash)) {
      const left = this.registerFailedTry(k);
      return { ok: false, error: left ? 'otp_invalid' : 'otp_locked', triesLeft: left };
    }
    const meta = JSON.parse(JSON.stringify(r.meta));
    if (consume) this._m.delete(k);
    return { ok: true, meta };
  }
  verify(key, code) { return this._validate(key, code, true); }
  check(key, code) { return this._validate(key, code, false); }
  registerFailedTry(key) {
    const r = this._m.get(this._key(key));
    if (!r || Date.now() >= r.exp) return 0;
    r.tries = Math.min(this.max, r.tries + 1);
    return Math.max(0, this.max - r.tries);
  }
  peek(key) {
    const k = this._key(key), r = this._m.get(k);
    if (!r) return null;
    if (Date.now() >= r.exp) { this._m.delete(k); return null; }
    return { exp: r.exp, tries: r.tries, meta: JSON.parse(JSON.stringify(r.meta)), code: null };
  }
  clear(key) { this._m.delete(this._key(key)); }
}
