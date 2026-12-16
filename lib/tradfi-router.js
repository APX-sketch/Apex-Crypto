import express from 'express';
import rateLimit from 'express-rate-limit';
import { TradFiMarket } from './tradfi-market.js';
import { TradFiService } from './tradfi-service.js';

const noStore = res => res.setHeader('Cache-Control', 'no-store');

export function installTradFi({ app, pool, authenticate, store, markets, quoteMany, klines, spotAvailable, onInvalidate, onSnapshotPersisted, waitLegacy, readOnly = false, feeBps = 10, reconcileMs = 300000, tickMs = 2000, quoteTtlMs = 5000, candleTtlMs = 60000, logger = console }) {
  const market = new TradFiMarket({
    exists: async sym => {
      if (!markets.get(sym)) { try { await markets.ensureReady(); } catch (_) {} }
      return !!markets.get(sym);
    },
    quoteMany,
    klines,
    quoteTtlMs,
    candleTtlMs,
    logger,
  });
  const service = new TradFiService({ pool, store, quotes: t => market.quotesFor(t), spotAvailable, onInvalidate, onSnapshotPersisted, waitLegacy, feeBps, readOnly });

  const router = express.Router();
  const limiter = rateLimit({ windowMs: 60000, max: 30, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'too_many_operations' } });

  // Public market data. Cached upstream; safe to share across users.
  router.get('/catalog', async (req, res) => {
    try {
      const list = await market.resolve();
      res.setHeader('Cache-Control', 'public, max-age=120');
      res.json({ ok: true, available: list.length > 0, assets: list.map(({ ticker, name, nameAr, category, color, currency }) => ({ ticker, name, nameAr, category, color, currency })), reason: list.length ? null : 'market_unavailable', updatedAt: Date.now() });
    } catch (e) { res.status(503).json({ ok: false, available: false, error: 'catalog_unavailable' }); }
  });
  router.get('/quotes', async (req, res) => {
    try {
      const raw = String(req.query.tickers || '').toUpperCase().split(',').filter(Boolean).slice(0, 30);
      if (raw.some(t => !/^[A-Z.]{1,10}$/.test(t))) return res.status(400).json({ ok: false, error: 'bad_tickers' });
      const rows = await market.quotesFor(raw);
      res.setHeader('Cache-Control', 'private, max-age=3');
      res.json({ ok: true, quotes: rows.map(r => ({ ticker: r.ticker, price: r.price, changePct: r.changePct, high: r.high, low: r.low, quoteVolume: r.quoteVolume, status: r.status })), at: Date.now() });
    } catch (e) { res.status(503).json({ ok: false, error: 'quotes_unavailable' }); }
  });
  router.get('/candles', async (req, res) => {
    try {
      const asset = String(req.query.asset || '').toUpperCase();
      const interval = String(req.query.interval || '1h');
      const limit = Math.min(500, Math.max(50, Math.floor(Number(req.query.limit) || 500)));
      const endTime = req.query.endTime === undefined ? undefined : Number(req.query.endTime);
      if (endTime !== undefined && (!Number.isSafeInteger(endTime) || endTime <= 0)) return res.status(400).json({ ok: false, error: 'bad_cursor' });
      const data = await market.candlesFor(asset, interval, { endTime, limit });
      res.setHeader('Cache-Control', data.cached ? 'public, max-age=30' : 'private, max-age=15');
      res.json({
        ok: true, asset: data.asset, interval: data.interval, limit: data.limit,
        candles: (data.rows || []).map(r => ({ time: r.t, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v })),
        hasMore: !!data.hasMore, nextEndTime: data.nextEndTime ?? null, cached: !!data.cached,
      });
    } catch (e) {
      const code = ['bad_asset', 'bad_interval', 'asset_unavailable', 'candles_unavailable'].includes(e.message) ? e.message : 'candles_unavailable';
      res.status(code === 'asset_unavailable' || code === 'bad_asset' ? 404 : 503).json({ ok: false, error: code });
    }
  });

  // Authenticated account endpoints.
  const auth = express.Router();
  auth.use(authenticate);
  auth.use(async (req, res, next) => { noStore(res); if (service.failed) return res.status(503).json({ ok: false, error: 'tradfi_storage_unavailable' }); next(); });
  auth.get('/account', async (req, res) => { try { res.json(await service.read(req.user)); } catch (e) { res.status(503).json({ ok: false, error: 'tradfi_state_unavailable' }); } });
  auth.post('/operation', limiter, async (req, res) => {
    try { res.json(await service.operation(req.user, req.body || {})); }
    catch (e) {
      const known = new Set(['bad_request', 'bad_action', 'unexpected_field', 'idempotency_key_required', 'idempotency_conflict', 'state_conflict', 'bad_amount', 'bad_order', 'bad_symbol', 'bad_limit', 'bad_qty', 'size_too_small', 'insufficient_cash', 'insufficient_units', 'spot_reserved', 'order_not_found', 'market_unavailable', 'invalid_number']);
      const code = known.has(e.message) ? e.message : 'tradfi_operation_unavailable';
      res.status(code === 'market_unavailable' || code === 'tradfi_operation_unavailable' ? 503 : 409).json({ ok: false, error: code, outcome: code === 'tradfi_operation_unavailable' ? 'unknown' : 'rejected' });
    }
  });
  auth.get('/orders', async (req, res) => {
    try { const s = await service.snapshot(req.user); res.json({ ok: true, orders: s.orders, history: s.history }); }
    catch (e) { res.status(503).json({ ok: false, error: 'tradfi_state_unavailable' }); }
  });
  router.use(auth);

  app.use('/api/tradfi', router);

  if (!readOnly) {
    service.ready = service.init().catch(e => { service.failed = true; console.error('[tradfi-init]', e.message); });
    const worker = setInterval(() => {
      if (service.failed || !service.hasActive()) return;
      service.ready.then(() => service.tick()).catch(e => logger.warn?.('[tradfi-worker]', e.message));
    }, Math.max(1000, tickMs));
    worker.unref?.();
    const reconcile = setInterval(() => {
      if (service.failed) return;
      service.ready.then(() => service.reconcile()).catch(e => logger.warn?.('[tradfi-reconcile]', e.message));
    }, Math.max(60000, reconcileMs));
    reconcile.unref?.();
    service.stop = () => { clearInterval(worker); clearInterval(reconcile); };
  }
  service.statsOf = () => ({ ...service.stats, accounts: service.accounts.size, openOrderAccounts: service.active.size, market: market.stats });
  return service;
}
