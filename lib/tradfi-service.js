import { randomUUID, createHash } from 'node:crypto';
const SCALE = 100000000n;
const hashOf = v => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const parse = v => {
  if (typeof v === 'bigint') return v;
  const s = String(v ?? '').trim();
  if (!/^\d{1,15}(\.\d{1,8})?$/.test(s)) throw Error('invalid_number');
  const [a, b = ''] = s.split('.');
  return BigInt(a) * SCALE + BigInt(b.padEnd(8, '0'));
};
const money = v => (Number(v) / 1e8).toFixed(8);
const short = v => { const s = (Number(v) / 1e8).toFixed(8).replace(/\.?0+$/, ''); return s || '0'; };
const sum = (list, f) => list.reduce((n, x) => n + f(x), 0n);

export class TradFiService {
  constructor({ pool, store, quotes, spotAvailable, onInvalidate, onSnapshotPersisted, waitLegacy, feeBps = 10, readOnly = false }) {
    Object.assign(this, { pool, store, quotes, spotAvailable, onInvalidate, onSnapshotPersisted, waitLegacy, readOnly });
    this.feeBps = BigInt(Math.max(0, Math.min(200, Math.floor(feeBps))));
    this.accounts = new Map(); this.active = new Set(); this.tail = Promise.resolve();
    this.failed = false; this.locked = false; this.mirroring = false; this.ticking = false; this.reconcileFlight = null;
    this.onInvalidate = onInvalidate || (() => {}); this.onSnapshotPersisted = onSnapshotPersisted || (() => {});
    this.waitLegacy = waitLegacy || (async () => {});
    this.stats = { reads: 0, mutations: 0, settlementTransactions: 0, fills: 0, reconciliations: 0 };
  }
  queue(fn) { const work = this.tail.then(fn); this.tail = work.catch(() => {}); return work; }
  initial() { return { cash: '0.00000000', units: {}, orders: [], history: [], keys: [], revision: 0 }; }
  normalize(raw) {
    const a = raw && typeof raw === 'object' ? raw : this.initial();
    a.cash = money(parse(a.cash || '0'));
    a.units = a.units && typeof a.units === 'object' ? a.units : {};
    for (const k of Object.keys(a.units)) a.units[k] = money(parse(a.units[k] || '0'));
    a.orders = Array.isArray(a.orders) ? a.orders.filter(o => o && o.status === 'open') : [];
    a.history = Array.isArray(a.history) ? a.history : [];
    a.keys = Array.isArray(a.keys) ? a.keys : [];
    a.revision = Math.max(0, Math.floor(Number(a.revision) || 0));
    return a;
  }
  clone(a) { return this.normalize(JSON.parse(JSON.stringify(a))); }
  availableCash(a) { return parse(a.cash) - sum(a.orders.filter(o => o.side === 'buy'), o => parse(o.amount)); }
  availableUnits(a, sym) { return parse(a.units[sym] || '0') - sum(a.orders.filter(o => o.side === 'sell' && o.sym === sym), o => parse(o.qty)); }
  activeSymbols() { return [...new Set([...this.active].flatMap(id => (this.accounts.get(id)?.orders || []).map(o => o.sym)))].filter(Boolean); }
  hasActive() { return this.active.size > 0; }
  rememberAccount(id, a) {
    const key = String(id);
    this.accounts.set(key, this.clone(a));
    if (a.orders.length) this.active.add(key); else this.active.delete(key);
  }
  async init() {
    if (this.readOnly) throw Error('read_only_instance');
    await this.pool.query('CREATE TABLE IF NOT EXISTS apex_tradfi_accounts (user_id VARCHAR(80) PRIMARY KEY,revision BIGINT NOT NULL,state LONGTEXT NOT NULL,updated_at BIGINT NOT NULL) ENGINE=InnoDB');
    await this.pool.query('CREATE TABLE IF NOT EXISTS apex_tradfi_events (event_id VARCHAR(80) PRIMARY KEY,user_id VARCHAR(80) NOT NULL,kind VARCHAR(40) NOT NULL,payload LONGTEXT NOT NULL,created_at BIGINT NOT NULL,INDEX tradfi_events_user (user_id,created_at)) ENGINE=InnoDB');
    await this.pool.query('CREATE TABLE IF NOT EXISTS apex_tradfi_requests (user_id VARCHAR(80) NOT NULL,request_key VARCHAR(80) NOT NULL,request_hash CHAR(64) NOT NULL,revision BIGINT NOT NULL,created_at BIGINT NOT NULL,PRIMARY KEY(user_id,request_key)) ENGINE=InnoDB');
    const [rows] = await this.pool.query('SELECT user_id,state FROM apex_tradfi_accounts');
    for (const row of rows) { try { this.rememberAccount(row.user_id, this.normalize(JSON.parse(row.state))); } catch (e) { console.warn('[tradfi-init]', e.message); } }
  }
  async reconcile() {
    if (this.failed || this.readOnly) return;
    if (this.reconcileFlight) return this.reconcileFlight;
    const work = this.queue(async () => {
      this.stats.reconciliations++;
      const [rows] = await this.pool.query('SELECT user_id,revision FROM apex_tradfi_accounts');
      const found = new Set();
      for (const r of rows) {
        const id = String(r.user_id); found.add(id);
        const local = this.accounts.get(id);
        if (!local || Number(local.revision) !== Number(r.revision)) {
          const [full] = await this.pool.query('SELECT state FROM apex_tradfi_accounts WHERE user_id=?', [id]);
          if (!full.length) continue;
          this.rememberAccount(id, this.normalize(JSON.parse(full[0].state)));
          this.onInvalidate(id);
        }
      }
      for (const id of [...this.accounts.keys()]) if (!found.has(id)) { this.accounts.delete(id); this.active.delete(id); }
    }).catch(e => { this.failed = true; this.locked = true; throw e; }).finally(() => { this.reconcileFlight = null; });
    this.reconcileFlight = work; return work;
  }
  async snapshot(user) {
    const id = String(user.id);
    const a = this.accounts.get(id) || this.initial();
    const held = Object.keys(a.units).filter(k => parse(a.units[k]) > 0n);
    const prices = {};
    if (held.length) {
      const priceRows = await this.quotes(held);
      for (const q of priceRows) if (q.price) prices[q.ticker] = q.price;
    }
    let holdingsValue = 0n, allPriced = true;
    for (const [sym, q] of Object.entries(a.units)) {
      const qty = parse(q); if (!qty) continue;
      const p = prices[sym]; if (!p) { allPriced = false; continue; }
      holdingsValue += qty * parse(String(p)) / SCALE;
    }
    const cash = parse(a.cash), reserved = sum(a.orders.filter(o => o.side === 'buy'), o => parse(o.amount));
    return {
      ok: true, mode: 'platform', accountId: id, revision: a.revision,
      cash: Number(cash) / 1e8, reservedCash: Number(reserved) / 1e8, availableCash: Number(cash - reserved) / 1e8,
      holdings: Object.entries(a.units).filter(([, q]) => parse(q) > 0n).map(([sym, q]) => ({ ticker: sym, qty: Number(parse(q)) / 1e8, price: prices[sym] ?? null, value: prices[sym] ? Number(parse(q)) / 1e8 * prices[sym] : null })),
      holdingsValue: allPriced ? Number(holdingsValue) / 1e8 : null,
      equity: allPriced ? Number(cash + holdingsValue) / 1e8 : null,
      orders: a.orders.map(o => ({ ...o, remaining: o.side === 'buy' ? Number(parse(o.amount)) / 1e8 : Number(parse(o.qty)) / 1e8 })),
      history: a.history.slice(0, 40), marketStatus: allPriced ? 'ok' : 'partial',
      rules: { feeBps: Number(this.feeBps), minOrderUsdt: 1, venue: 'platform_internal', priceSource: 'binance_spot_mark', fractional: true },
      spot: Number(this.spotAvailable ? this.spotAvailable(id) : 0),
    };
  }
  async read(user) {
    if (this.failed) throw Error('storage_reconciliation_required');
    const id = String(user.id);
    if (!this.accounts.has(id)) this.accounts.set(id, this.initial());
    this.stats.reads++;
    return this.snapshot(user);
  }
  async operation(user, body) {
    if (this.failed) throw Error('storage_reconciliation_required');
    if (this.readOnly) throw Error('read_only_instance');
    const id = String(user.id);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('bad_request');
    const allowed = { transfer: ['direction', 'amount'], order: ['kind', 'sym', 'side', 'type', 'amount', 'qty', 'limit'], cancel: ['id'] };
    if (!body.action || typeof body.action !== 'string') throw Error('bad_request');
    if (!Object.hasOwn(allowed, body.action)) throw Error('bad_action');
    for (const k of Object.keys(body)) if (!['action', 'key', 'revision', ...allowed[body.action]].includes(k)) throw Error('unexpected_field');
    if (!/^[-a-zA-Z0-9]{16,80}$/.test(String(body.key || ''))) throw Error('idempotency_key_required');
    if (!Number.isSafeInteger(body.revision) || body.revision < 0) throw Error('state_conflict');
    return this.queue(async () => {
      let conn, committed = false, platformSnapshot = null;
      try {
        await this.waitLegacy();
        this.locked = true;
        conn = await this.pool.getConnection(); await conn.beginTransaction();
        const [rows] = await conn.query('SELECT state FROM apex_tradfi_accounts WHERE user_id=? FOR UPDATE', [id]);
        let a = rows.length ? this.normalize(JSON.parse(rows[0].state)) : this.initial();
        const before = JSON.stringify(a);
        const [req] = await conn.query('SELECT request_hash FROM apex_tradfi_requests WHERE user_id=? AND request_key=?', [id, body.key]);
        if (req.length) {
          if (req[0].request_hash !== hashOf(body)) throw Error('idempotency_conflict');
          const snap = await this.snapshot(user);
          return { ...snap, replayed: true };
        }
        if (body.revision !== a.revision) throw Error('state_conflict');
        if (a.keys.some(k => k.key === body.key)) throw Error('idempotency_conflict');
        const historyStart = new Set(a.history.map(h => h.id));
        if (body.action === 'transfer') {
          const dir = String(body.direction), amount = parse(body.amount);
          if (!['to_tradfi', 'to_spot'].includes(dir) || amount <= 0n) throw Error('bad_amount');
          if (dir === 'to_tradfi') {
            const spot = parse(String(this.spotAvailable(id).toFixed(8)));
            if (amount > spot) throw Error('spot_reserved');
            const data = JSON.parse(JSON.stringify(this.store.db));
            const target = data.users.find(u => String(u.id) === id);
            if (!target) throw Error('account_not_found');
            target.balances = { ...(target.balances || {}), USDT: Number((spot - amount)) / 1e8 };
            a.cash = money(parse(a.cash) + amount);
            a.history.unshift({ id: randomUUID(), type: 'transfer_in', amount: Number(amount) / 1e8, at: Date.now() });
            platformSnapshot = JSON.stringify(data);
            await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', platformSnapshot, Date.now()]);
          } else {
            if (amount > this.availableCash(a)) throw Error('insufficient_cash');
            const spot = parse(String(this.spotAvailable(id).toFixed(8)));
            const data = JSON.parse(JSON.stringify(this.store.db));
            const target = data.users.find(u => String(u.id) === id);
            if (!target) throw Error('account_not_found');
            target.balances = { ...(target.balances || {}), USDT: Number((spot + amount)) / 1e8 };
            a.cash = money(parse(a.cash) - amount);
            a.history.unshift({ id: randomUUID(), type: 'transfer_out', amount: Number(amount) / 1e8, at: Date.now() });
            platformSnapshot = JSON.stringify(data);
            await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', platformSnapshot, Date.now()]);
          }
        } else if (body.action === 'order') {
          const side = String(body.side), type = String(body.type), sym = String(body.sym || '').toUpperCase();
          if (!['buy', 'sell'].includes(side) || !['market', 'limit'].includes(type)) throw Error('bad_order');
          if (!/^[A-Z]{1,10}$/.test(sym)) throw Error('bad_symbol');
          const q = await this.quotes([sym]);
          const price = q[0]?.price;
          if (!price || !(price > 0)) throw Error('market_unavailable');
          const px = parse(String(price));
          const limit = type === 'limit' ? parse(body.limit) : null;
          if (limit !== null && limit <= 0n) throw Error('bad_limit');
          if (type === 'market') {
            if (side === 'buy') {
              const spend = parse(body.amount);
              if (spend < SCALE) throw Error('size_too_small');
              if (spend > this.availableCash(a)) throw Error('insufficient_cash');
              const fee = (spend * this.feeBps + 9999n) / 10000n;
              const qty = (spend - fee) * SCALE / px;
              if (qty <= 0n) throw Error('size_too_small');
              a.cash = money(parse(a.cash) - spend);
              a.units[sym] = money(parse(a.units[sym] || '0') + qty);
              a.history.unshift({ id: randomUUID(), type: 'buy', sym, qty: Number(qty) / 1e8, price: Number(px) / 1e8, fee: Number(fee) / 1e8, total: Number(spend) / 1e8, at: Date.now() });
            } else {
              const qty = parse(body.qty);
              if (qty <= 0n) throw Error('size_too_small');
              if (qty > this.availableUnits(a, sym)) throw Error('insufficient_units');
              const gross = qty * px / SCALE;
              if (gross < SCALE) throw Error('size_too_small');
              const fee = (gross * this.feeBps + 9999n) / 10000n;
              a.units[sym] = money(parse(a.units[sym] || '0') - qty);
              a.cash = money(parse(a.cash) + gross - fee);
              a.history.unshift({ id: randomUUID(), type: 'sell', sym, qty: Number(qty) / 1e8, price: Number(px) / 1e8, fee: Number(fee) / 1e8, total: Number(gross - fee) / 1e8, at: Date.now() });
            }
          } else {
            if (side === 'buy') {
              const amount = parse(body.amount);
              if (amount < SCALE) throw Error('size_too_small');
              if (amount > this.availableCash(a)) throw Error('insufficient_cash');
              a.orders.push({ id: randomUUID(), sym, side, type, amount: money(amount), limit: money(limit), status: 'open', createdAt: Date.now() });
            } else {
              const qty = parse(body.qty);
              if (qty <= 0n) throw Error('size_too_small');
              if (qty > this.availableUnits(a, sym)) throw Error('insufficient_units');
              a.orders.push({ id: randomUUID(), sym, side, type, qty: money(qty), limit: money(limit), status: 'open', createdAt: Date.now() });
            }
          }
        } else {
          const orderId = String(body.id || '');
          const order = a.orders.find(o => o.id === orderId);
          if (!order) throw Error('order_not_found');
          order.status = 'cancelled'; order.closedAt = Date.now();
          a.orders = a.orders.filter(o => o.status === 'open');
          a.history.unshift({ id: randomUUID(), type: 'cancel', sym: order.sym, side: order.side, at: Date.now() });
        }
        a.revision += 1;
        a.keys.push({ key: body.key, hash: hashOf(body) });
        a.keys = a.keys.slice(-200);
        a.history = a.history.slice(0, 200);
        for (const h of a.history) if (!historyStart.has(h.id)) await conn.query('INSERT INTO apex_tradfi_events (event_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)', [h.id, id, h.type, JSON.stringify(h), h.at || Date.now()]);
        await conn.query('INSERT INTO apex_tradfi_requests (user_id,request_key,request_hash,revision,created_at) VALUES (?,?,?,?,?)', [id, body.key, hashOf(body), a.revision, Date.now()]);
        await conn.query('INSERT INTO apex_tradfi_accounts (user_id,revision,state,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),state=VALUES(state),updated_at=VALUES(updated_at)', [id, a.revision, JSON.stringify(a), Date.now()]);
        await conn.commit(); committed = true;
        this.stats.mutations++;
        if (platformSnapshot !== null) {
          const target = this.store.findUserById(id) || (this.store.db && (this.store.db.users || []).find(u => String(u.id) === id));
          if (target) { target.balances = { ...(target.balances || {}), USDT: JSON.parse(platformSnapshot).users.find(u => String(u.id) === id).balances.USDT }; }
          this.mirroring = true; try { this.store._save(); } catch (e) { console.warn('[tradfi-mirror]', e.message); } finally { this.mirroring = false; }
          this.onSnapshotPersisted(platformSnapshot);
        }
        this.rememberAccount(id, a);
        this.onInvalidate(id);
        return { ...(await this.snapshot(user)), replayed: false, changed: JSON.stringify(a) !== before };
      } catch (e) {
        if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
        throw e;
      } finally { if (conn) conn.release(); this.locked = this.failed; }
    });
  }
  // Fill limit orders from cache. SQL is opened only when a fill is actually possible.
  async tick() {
    if (this.failed || this.readOnly || this.ticking || !this.hasActive()) return;
    this.ticking = true;
    try {
      const symbols = this.activeSymbols();
      if (!symbols.length) return;
      const rows = await this.quotes(symbols);
      const prices = new Map(rows.filter(r => r.price).map(r => [r.ticker, r.price]));
      if (!prices.size) return;
      for (const id of [...this.active]) {
        const a = this.accounts.get(id); if (!a) continue;
        const crosses = a.orders.some(o => { const p = prices.get(o.sym); return p && (o.side === 'buy' ? p <= Number(o.limit) : p >= Number(o.limit)); });
        if (crosses) await this.settle(id, prices);
      }
    } finally { this.ticking = false; }
  }
  async settle(id, prices) {
    let conn, committed = false;
    try {
      this.locked = true;
      conn = await this.pool.getConnection(); await conn.beginTransaction();
      const [rows] = await conn.query('SELECT state FROM apex_tradfi_accounts WHERE user_id=? FOR UPDATE', [id]);
      if (!rows.length) return;
      const a = this.normalize(JSON.parse(rows[0].state));
      const start = new Set(a.history.map(h => h.id));
      let filled = 0;
      for (const o of [...a.orders]) {
        const p = prices.get(o.sym); if (!p) continue;
        const px = parse(String(p));
        const hit = o.side === 'buy' ? px <= parse(o.limit) : px >= parse(o.limit);
        if (!hit) continue;
        if (o.side === 'buy') {
          const spend = parse(o.amount), fee = (spend * this.feeBps + 9999n) / 10000n, qty = (spend - fee) * SCALE / px;
          if (qty <= 0n) continue;
          a.cash = money(parse(a.cash) - spend);
          a.units[o.sym] = money(parse(a.units[o.sym] || '0') + qty);
          a.history.unshift({ id: randomUUID(), type: 'buy', sym: o.sym, qty: Number(qty) / 1e8, price: Number(px) / 1e8, fee: Number(fee) / 1e8, total: Number(spend) / 1e8, at: Date.now(), orderId: o.id });
        } else {
          const qty = parse(o.qty), gross = qty * px / SCALE, fee = (gross * this.feeBps + 9999n) / 10000n;
          if (qty <= 0n || gross <= 0n) continue;
          a.units[o.sym] = money(parse(a.units[o.sym] || '0') - qty);
          a.cash = money(parse(a.cash) + gross - fee);
          a.history.unshift({ id: randomUUID(), type: 'sell', sym: o.sym, qty: Number(qty) / 1e8, price: Number(px) / 1e8, fee: Number(fee) / 1e8, total: Number(gross - fee) / 1e8, at: Date.now(), orderId: o.id });
        }
        a.orders = a.orders.filter(x => x.id !== o.id);
        filled++;
      }
      if (!filled) { await conn.rollback(); return; }
      a.revision += 1; a.history = a.history.slice(0, 200);
      for (const h of a.history) if (!start.has(h.id)) await conn.query('INSERT INTO apex_tradfi_events (event_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)', [h.id, id, h.type, JSON.stringify(h), h.at || Date.now()]);
      await conn.query('INSERT INTO apex_tradfi_accounts (user_id,revision,state,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),state=VALUES(state),updated_at=VALUES(updated_at)', [id, a.revision, JSON.stringify(a), Date.now()]);
      await conn.commit(); committed = true;
      this.stats.settlementTransactions++; this.stats.fills += filled;
      this.rememberAccount(id, a); this.onInvalidate(id);
    } catch (e) {
      if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
      console.warn('[tradfi-settle]', e.message);
    } finally { if (conn) conn.release(); this.locked = this.failed; }
  }
}
