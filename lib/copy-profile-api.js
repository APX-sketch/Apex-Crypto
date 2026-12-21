/* ============================================================
   النسخ — واجهة بروفايل المتداول (قراءة فقط + أرقام حقيقية)
   يقرأ من جداول المنصّة الموجودة أصلاً:
   copy_traders · copy_relations · copy_perf · copy_room · copy_reviews
   ما بيخترع ولا رقم: أي حقل بلا بيانات بيرجع null والواجهة بتعرض «—».
   ============================================================ */

export function installCopyProfile({ app, requireUser, db, log } = {}) {
  if (!app || !db) return;
  const warn = (m) => { try { log?.warn?.(m); } catch (_) { } };
  const uid = (req) => String((req.user && (req.user.uid || req.user.id)) || '');

  /* ---------- جسر التوثيق: الصفحات بالمتصرّف بتحمل كوكي apex_token بلا هيدر Authorization ----------
     requireUser بيقرأ الهيدر بس، فكانت كل نداءات صفحة النسخ ترجع 401 رغم إنك مسجّل دخول.
     هون منسخّن التوكن من الكوكي للهيدر — للطلبات نفس-الموقع فقط (حماية CSRF). */
  const COOKIE_NAMES = ['apex_token', 'apex_session'];
  function cookieAuthBridge(req, res, next) {
    try {
      if (String(req.headers.authorization || '').startsWith('Bearer ')) return next();
      const site = String(req.headers['sec-fetch-site'] || '');
      if (site && site !== 'same-origin' && site !== 'none') return next();
      const raw = String(req.headers.cookie || '');
      for (const part of raw.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        const k = part.slice(0, i).trim();
        if (COOKIE_NAMES.indexOf(k) < 0) continue;
        let tok = part.slice(i + 1).trim();
        try { tok = decodeURIComponent(tok); } catch (_) { }
        if (tok) { req.headers.authorization = 'Bearer ' + tok; break; }
      }
    } catch (_) { }
    return next();
  }
  app.use('/api/copy', cookieAuthBridge);

  const q = async (sql, args) => {
    try { const [rows] = await db.query(sql, args || []); return rows || []; }
    catch (e) { warn('[copy] ' + e.message); return []; }
  };
  const num = (v) => (v == null || v === '' ? null : Number(v));
  const DAY = 864e5;

  /* ---------- بروفايل كامل: بيانات + أداء + منحنى + توزيع ---------- */
  app.get('/api/copy/profile/:id', requireUser, async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=20');
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'bad_id' });
    const win = Math.max(1, Math.min(365, Number(req.query.days) || 30));
    const since = Date.now() - win * DAY;

    const [t] = await q(
      'SELECT user_id, display_name, bio, strategy, risk, roi30, win_rate, status, created_at, profit_share, kind, wallet_type, vault_amt FROM copy_traders WHERE user_id = ?', [id]);
    if (!t) return res.status(404).json({ ok: false, error: 'not_found' });

    const [agg] = await q(
      'SELECT COUNT(*) AS trades,' +
      ' COALESCE(SUM(pnl),0) AS pnl,' +
      ' COALESCE(SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END),0) AS wins,' +
      ' COALESCE(SUM(CASE WHEN pnl < 0 THEN 1 ELSE 0 END),0) AS losses,' +
      ' COALESCE(AVG(roi_pct),0) AS avgRoi,' +
      ' MIN(closed_at) AS firstAt, MAX(closed_at) AS lastAt' +
      ' FROM copy_perf WHERE trader_id = ?', [id]);

    const [w30] = await q(
      'SELECT COUNT(*) AS trades, COALESCE(SUM(pnl),0) AS pnl,' +
      ' COALESCE(SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END),0) AS wins' +
      ' FROM copy_perf WHERE trader_id = ? AND closed_at >= ?', [id, since]);

    const rows = await q(
      'SELECT closed_at, pnl, roi_pct, symbol FROM copy_perf WHERE trader_id = ? AND closed_at >= ?' +
      ' ORDER BY closed_at ASC LIMIT 600', [id, since]);

    /* منحنى تراكمي بالأرقام المطلقة (PnL) — الواجهة بتحوّله لنسبة من رأس المال */
    let acc = 0;
    const series = rows.map((r) => { acc += Number(r.pnl) || 0; return { t: Number(r.closed_at) || 0, pnl: acc, step: Number(r.pnl) || 0 }; });

    const [aum] = await q('SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS amount FROM copy_relations WHERE trader_id = ?', [id]);
    const [rev] = await q('SELECT COALESCE(AVG(rating),0) AS avg, COUNT(*) AS n FROM copy_reviews WHERE trader_id = ?', [id]);

    /* توزيع الأصول: مراكز مفتوحة بالهامش، وإذا ما في → توزيع الصفقات المغلقة */
    let alloc = await q(
      "SELECT symbol, SUM(ABS(margin)) AS v FROM copy_room WHERE user_id = ? AND status = 'open' GROUP BY symbol ORDER BY v DESC LIMIT 6", [id]);
    let allocMode = 'open';
    if (!alloc.length) {
      alloc = await q(
        'SELECT symbol, COUNT(*) AS v FROM copy_perf WHERE trader_id = ? GROUP BY symbol ORDER BY v DESC LIMIT 6', [id]);
      allocMode = alloc.length ? 'trades' : 'none';
    }
    const allocTotal = alloc.reduce((s, r) => s + (Number(r.v) || 0), 0) || 0;

    const base = Number(t.vault_amt) || 0;
    const pnl30 = Number(w30.pnl) || 0;
    const roi30 = base > 0 ? +(pnl30 / base * 100).toFixed(2) : null;
    const trades30 = Number(w30.trades) || 0;
    const winRate = trades30 ? +(Number(w30.wins) / trades30 * 100).toFixed(1) : (Number(agg.trades) ? +(Number(agg.wins) / Number(agg.trades) * 100).toFixed(1) : null);

    res.json({
      ok: true,
      days: win,
      trader: {
        id: Number(t.user_id), name: t.display_name, bio: t.bio || '', strategy: t.strategy || '',
        risk: t.risk || 'mid', kind: t.kind || 'futures', wallet: t.wallet_type || 'public',
        fee: Number(t.profit_share) || 0, since: Number(t.created_at) || 0,
      },
      stats: {
        roi30: roi30 == null ? Number(t.roi30) || null : roi30,
        pnl30: pnl30,
        pnl: Number(agg.pnl) || 0,
        trades: Number(agg.trades) || 0,
        trades30: trades30,
        winRate: winRate,
        avgRoi: Number(agg.avgRoi) || null,
        firstAt: Number(agg.firstAt) || null,
        lastAt: Number(agg.lastAt) || null,
        aum: Number(aum.amount) || 0,
        vault: base || null,
        copiers: Number(aum.n) || 0,
        rating: Number(rev.avg) || 0,
        reviews: Number(rev.n) || 0,
      },
      series,
      alloc: alloc.map((r) => ({ symbol: r.symbol, v: Number(r.v) || 0, pct: allocTotal ? +((Number(r.v) || 0) / allocTotal * 100).toFixed(1) : 0 })),
      allocMode,
      recent: rows.slice(-12).reverse().map((r) => ({ t: Number(r.closed_at) || 0, pnl: Number(r.pnl) || 0, roi: Number(r.roi_pct) || 0, symbol: r.symbol })),
    });
  });

  /* ---------- جدول المتداولين: نفس أرقام البروفايل (بلا تكرار منطق) ---------- */
  app.get('/api/copy/board', requireUser, async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=20');
    const me = uid(req);
    const rows = await q(
      'SELECT t.user_id, t.display_name, t.bio, t.strategy, t.risk, t.kind, t.wallet_type, t.profit_share, t.vault_amt,' +
      ' (SELECT COUNT(*) FROM copy_relations r WHERE r.trader_id = t.user_id) AS copiers,' +
      ' (SELECT COALESCE(SUM(r.amount),0) FROM copy_relations r WHERE r.trader_id = t.user_id) AS aum,' +
      ' (SELECT COUNT(*) FROM copy_relations r WHERE r.trader_id = t.user_id AND r.copier_id = ?) AS mine,' +
      ' (SELECT COALESCE(AVG(rv.rating),0) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS rating,' +
      ' (SELECT COUNT(*) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS reviews,' +
      ' (SELECT COUNT(*) FROM copy_perf p WHERE p.trader_id = t.user_id) AS trades,' +
      ' (SELECT COALESCE(SUM(p.pnl),0) FROM copy_perf p WHERE p.trader_id = t.user_id AND p.closed_at >= ?) AS pnl30' +
      " FROM copy_traders t WHERE t.status = 'active' ORDER BY pnl30 DESC LIMIT 100", [me, Date.now() - 30 * DAY]);

    const traders = rows.map((r) => {
      const base = Number(r.vault_amt) || 0;
      const pnl30 = Number(r.pnl30) || 0;
      return {
        id: Number(r.user_id), name: r.display_name, bio: r.bio || '', strategy: r.strategy || '',
        risk: r.risk || 'mid', kind: r.kind || 'futures', wallet: r.wallet_type || 'public',
        fee: Number(r.profit_share) || 0,
        copiers: Number(r.copiers) || 0, aum: Number(r.aum) || 0, mine: Number(r.mine) > 0,
        rating: Number(r.rating) || 0, reviews: Number(r.reviews) || 0,
        trades: Number(r.trades) || 0, pnl30,
        roi30: base > 0 ? +(pnl30 / base * 100).toFixed(2) : null,
      };
    });

    const [mine] = await q('SELECT user_id FROM copy_traders WHERE user_id = ?', [me]);
    const [glob] = await q(
      "SELECT (SELECT COUNT(*) FROM copy_traders WHERE status='active') AS traders," +
      ' (SELECT COALESCE(SUM(amount),0) FROM copy_relations) AS aum,' +
      ' (SELECT COUNT(*) FROM copy_relations) AS copies');

    res.json({ ok: true, traders, isTrader: !!mine, stats: glob || {} });
  });
}
