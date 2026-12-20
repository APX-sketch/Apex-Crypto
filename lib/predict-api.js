/* ============================================================
   Predictions (توقّع) — توقّعات مباريات كرة القدم

   • المباريات والشعارات والنتائج والترتيب: 365Scores (واجهة عامة بلا مفتاح).
   • الأسعار: محرّك أسعار داخل المنصّة (Poisson من ترتيب الدوري) — السوق سوقك
     والأوامر تُنفَّذ على منصّتك، ما في أي طرف ثالث بالعمليات.
   • كاش: يوم = طلب واحد (١٠ دقائق)، ترتيب دوري = طلب كل ١٢ ساعة، وعلى القرص كذلك.
   • العمليات: شراء/بيع أسهم + مراكز + تسوية تلقائية بعد نهاية المباراة،
     والخصم/الإضافة على جدول wallets (USDT) داخل transaction.
   ============================================================ */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpsRequest } from 'node:https';
import { gunzipSync } from 'node:zlib';

const FEED = 'https://webws.365scores.com/web';
const LOGO = 'https://imagecache.365scores.com/image/upload/f_png,w_80,h_80,c_limit,q_auto:eco/v1/Competitors/';
const DAY_TTL = 10 * 60 * 1000;
const TABLE_TTL = 12 * 3600 * 1000;
const MATCH_TTL = 45 * 1000;
const SETTLE_EVERY = 5 * 60 * 1000;
const MAX_LEAGUES = 10;
const SPREAD = 0.05;

/* أسماء عربية لأشهر البطولات (المفتاح: اسم البطولة عند 365Scores) */
const LEAGUE_AR = {
  'Premier League': 'الدوري الإنجليزي الممتاز',
  'LaLiga': 'الدوري الإسباني',
  'Serie A': 'الدوري الإيطالي',
  'Bundesliga': 'الدوري الألماني',
  'Ligue 1': 'الدوري الفرنسي',
  'UEFA Champions League': 'دوري أبطال أوروبا',
  'UEFA Europa League': 'الدوري الأوروبي',
  'Saudi Pro League': 'الدوري السعودي',
  'Egyptian Premier League': 'الدوري المصري',
  'Moroccan Botola Pro': 'الدوري المغربي',
  'Turkish Super Lig': 'الدوري التركي',
  'Eredivisie': 'الدوري الهولندي',
  'Liga Portugal': 'الدوري البرتغالي',
  'Championship': 'دوري البطولة الإنجليزي',
  'MLS': 'الدوري الأمريكي',
  'Qatar Stars League': 'الدوري القطري',
  'UAE Pro League': 'الدوري الإماراتي',
  'AFC Champions League': 'دوري أبطال آسيا',
  'CAF Champions League': 'دوري أبطال أفريقيا',
  'Copa del Rey': 'كأس ملك إسبانيا',
  'Coppa Italia': 'كأس إيطاليا',
  'Coupe de France': 'كأس فرنسا',
  'DFB Pokal': 'كأس ألمانيا',
  'FA Cup': 'كأس الاتحاد الإنجليزي',
  'Carabao Cup': 'كأس الرابطة الإنجليزية',
  'Brasileirão': 'الدوري البرازيلي',
  'Liga Profesional': 'الدوري الأرجنتيني',
  'Pro League': 'الدوري البلجيكي',
  'Super League': 'الدوري اليوناني',
  'Scottish Premiership': 'الدوري الاسكتلندي',
};

/* ------------------------------ شبكة ------------------------------ */
function httpJson(url, timeoutMs = 12000, extra = {}) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      headers: { accept: 'application/json', 'accept-encoding': 'gzip', 'user-agent': 'Mozilla/5.0 ApexPredict/1.0', ...extra },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          let buf = Buffer.concat(chunks);
          if (String(res.headers['content-encoding'] || '').includes('gzip')) buf = gunzipSync(buf);
          if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error('http_' + res.statusCode));
          resolve(JSON.parse(buf.toString('utf8')));
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

async function getJson(url, timeoutMs = 12000) {
  if (typeof fetch === 'function') {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: c.signal, headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 ApexPredict/1.0' } });
      if (!res.ok) throw new Error('http_' + res.status);
      return await res.json();
    } finally { clearTimeout(t); }
  }
  return httpJson(url, timeoutMs);
}

/* ------------------------------ النموذج ------------------------------ */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const LAMBDA_HOME = 1.45, LAMBDA_AWAY = 1.13;
const poisson = (l, k) => { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; };
const shrunk = (v, n, prior, g = 8) => (v * n + prior * g) / (n + g);

function strengthFromRows(rows) {
  const teams = new Map();
  for (const r of rows || []) {
    const c = r.competitor || {};
    const played = Number(r.gamePlayed) || 0;
    if (!c.id || !played) continue;
    const gf = Number(r.for) || 0, ga = Number(r.against) || 0;
    teams.set(String(c.id), {
      att: clamp(shrunk(gf / played, played, LAMBDA_HOME) / LAMBDA_HOME, 0.55, 1.75),
      def: clamp(shrunk(ga / played, played, LAMBDA_AWAY) / LAMBDA_AWAY, 0.55, 1.75),
      played, form: String(r.pct || ''),
    });
  }
  return teams;
}

/* توزيع النتيجة النهائية انطلاقاً من نتيجة حالية (للمباريات المباشرة):
   نوزّع أهداف الوقت المتبقي فقط فوق النتيجة الحالية — نفس الحساب، أصغر بكثير. */
function outcomeFrom(lh, la, h0, a0) {
  let ph = 0, pd = 0, pa = 0; const over = { 1.5: 0, 2.5: 0, 3.5: 0 }; const scores = [];
  for (let i = 0; i <= 7; i++) for (let j = 0; j <= 7; j++) {
    const p = poisson(lh, i) * poisson(la, j);
    const H = h0 + i, A = a0 + j;
    if (H > A) ph += p; else if (H === A) pd += p; else pa += p;
    const tot = H + A;
    if (tot > 1.5) over[1.5] += p;
    if (tot > 2.5) over[2.5] += p;
    if (tot > 3.5) over[3.5] += p;
    scores.push({ s: H + '-' + A, p });
  }
  return { ph, pd, pa, over, scores };
}

function matchModel(teams, homeId, awayId, score, minute) {
  const h = teams.get(String(homeId)), a = teams.get(String(awayId));
  const lh = clamp(LAMBDA_HOME * (h ? h.att : 1) * (a ? a.def : 1), 0.2, 4.5);
  const la = clamp(LAMBDA_AWAY * (a ? a.att : 1) * (h ? h.def : 1), 0.15, 4.2);
  const live = Array.isArray(score) && Number.isFinite(Number(minute));
  const remain = live ? clamp((90 - Number(minute)) / 90, 0, 1) : 1;
  const r = outcomeFrom(lh * remain, la * remain, live ? Number(score[0]) : 0, live ? Number(score[1]) : 0);
  let ph = r.ph, pd = r.pd, pa = r.pa; const over = r.over, scores = r.scores;
  scores.sort((x, y) => y.p - x.p);
  const sum = ph + pd + pa || 1;
  return {
    probs: { home: ph / sum, draw: pd / sum, away: pa / sum },
    totals: [1.5, 2.5, 3.5].map((line) => ({ line, p: over[line] })),
    scores: scores.slice(0, 8).map((s) => ({ s: s.s, p: s.p })),
    xg: { home: lh, away: la },
    known: !!(h && a),
  };
}

const ask = (p) => clamp(p * (1 + SPREAD / 2) + 0.004, 0.02, 0.985);
const bid = (p) => clamp(p * (1 - SPREAD / 2) - 0.004, 0.015, 0.98);
const LABEL = { home: 'فوز {home}', draw: 'تعادل', away: 'فوز {away}' };

const dmy = (d) => String(d.getUTCDate()).padStart(2, '0') + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + d.getUTCFullYear();
const dayKey = (d) => d.toISOString().slice(0, 10);

/* ============================ التثبيت ============================ */
export function installPredict({ app, requireUser, dataDir, log, db, store } = {}) {
  const base = join(dataDir || join(process.cwd(), 'data'), 'predict');
  const logw = (m) => { try { log?.warn?.(m); } catch (_) { } };

  const dayCache = new Map();
  const tableCache = new Map();
  const matchCache = new Map();
  const history = new Map();

  function diskRead(name, fb) {
    try { const p = join(base, name); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fb; } catch (_) { return fb; }
  }
  function diskWrite(name, v) {
    try { mkdirSync(base, { recursive: true }); writeFileSync(join(base, name), JSON.stringify(v)); } catch (e) { logw('[predict] disk ' + e.message); }
  }
  const histDisk = diskRead('history.json', {});
  Object.keys(histDisk || {}).forEach((k) => history.set(k, histDisk[k]));
  let histDirty = false;
  function pushHistory(id, probs) {
    const arr = history.get(id) || [];
    const last = arr[arr.length - 1]; const t = Date.now();
    const moved = !last || Math.abs(last.home - probs.home) > 0.002 || Math.abs(last.away - probs.away) > 0.002;
    if (last && t - last.t < 45000 && !moved) return;
    arr.push({ t, home: +probs.home.toFixed(4), draw: +probs.draw.toFixed(4), away: +probs.away.toFixed(4) });
    while (arr.length > 900) arr.shift();
    history.set(id, arr); histDirty = true;
  }
  const histTimer = setInterval(() => { if (histDirty) { histDirty = false; diskWrite('history.json', Object.fromEntries(history)); } }, 90000);
  histTimer.unref?.();

  /* ---------- فحص الشعارات مرة واحدة على السيرفر ----------
     المصدر يعطي معرّف كل فريق، لكن كثير من الأندية الصغيرة بلا صورة (404).
     نفحص كل فريق مرة واحدة فقط (HEAD صغير)، ونخزّن النتيجة على القرص للأبد،
     فالمتصفح ما يستقبل ولا صورة مكسورة ولا طلب فاشل. */
  const logoKnown = new Map();
  let logoLoaded = false, logoWrites = 0, logoLastWrite = 0;
  function loadLogoKnown() {
    if (logoLoaded) return;
    logoLoaded = true;
    const d = diskRead('logos.json', null);
    if (d && d.map) Object.keys(d.map).forEach((k) => logoKnown.set(k, d.map[k]));
  }
  function saveLogoKnown() {
    const now = Date.now();
    if (now - logoLastWrite < 60000 && logoWrites < 40) { logoWrites += 1; return; }
    logoWrites = 0; logoLastWrite = now;
    const map = {};
    logoKnown.forEach((v, k) => { map[k] = v; });
    diskWrite('logos.json', { at: now, map });
  }
  function headExists(url) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; try { req.destroy(); } catch (_) { } resolve(v); } };
      const req = httpsRequest(url, { method: 'HEAD', timeout: 3500, headers: { 'user-agent': 'Mozilla/5.0', 'accept-encoding': 'identity' } }, (r) => {
        finish(r.statusCode >= 200 && r.statusCode < 400 ? true : (r.statusCode === 404 || r.statusCode === 403 ? false : null));
        r.resume();
      });
      req.on('timeout', () => finish(null));
      req.on('error', () => finish(null));
      req.end();
    });
  }
  async function verifyLogos(matches) {
    loadLogoKnown();
    const need = [];
    matches.forEach((m) => [m.home, m.away].forEach((t) => {
      const id = String(t.id);
      if (t.logo && !logoKnown.has(id) && need.indexOf(id) < 0) need.push(id);
    }));
    if (need.length) {
      const batch = need.slice(0, 30);
      const work = batch.map(async (id) => {
        const ok = await headExists(LOGO + id);
        if (ok === true || ok === false) logoKnown.set(id, ok ? 1 : 0);
      });
      await Promise.race([Promise.all(work), new Promise((r) => setTimeout(r, 900))]);
      saveLogoKnown();
    }
    matches.forEach((m) => [m.home, m.away].forEach((t) => {
      if (t.logo && logoKnown.get(String(t.id)) === 0) t.logo = '';
    }));
  }

  /* ---------- ترتيب الدوري: كاش واحد يخدم النموذج وجدول الترتيب معاً ---------- */
  function formOf(row, teamId) {
    const list = Array.isArray(row.detailedRecentForm) ? row.detailedRecentForm.slice(0, 5) : [];
    return list.map((g) => {
      const h = g.homeCompetitor || {}, a = g.awayCompetitor || {};
      const hs = Number(h.score), as = Number(a.score);
      if (!Number.isFinite(hs) || !Number.isFinite(as)) return '';
      const mine = Number(h.id) === Number(teamId) ? hs : as;
      const theirs = Number(h.id) === Number(teamId) ? as : hs;
      return mine > theirs ? 'W' : mine === theirs ? 'D' : 'L';
    }).join('');
  }
  function loadTableSync(cache) {
    /* مخزَّن على القرص → نحوّله Map/Object مرة واحدة فقط */
    const teams = new Map(Array.isArray(cache.teams) ? cache.teams : []);
    return { at: cache.at, teams, rows: Array.isArray(cache.rows) ? cache.rows : [] };
  }
  async function loadTable(competitionId) {
    const key = String(competitionId);
    const hit = tableCache.get(key);
    if (hit && Date.now() - hit.at < TABLE_TTL) return hit;
    const disk = diskRead('table-' + key + '.json', null);
    if (disk && Date.now() - disk.at < TABLE_TTL) {
      const row = loadTableSync(disk);
      tableCache.set(key, row);
      return row;
    }
    let teams = new Map(), rows = [];
    try {
      const body = await getJson(`${FEED}/standings/?appTypeId=5&langId=1&competitions=${encodeURIComponent(key)}`);
      const st = (body.standings || []).find((x) => x.isCurrentStage) || (body.standings || [])[0];
      const raw = (st && st.rows) || [];
      teams = strengthFromRows(raw);
      rows = raw.map((r) => {
        const c = r.competitor || {};
        return {
          rank: Number(r.position) || 0,
          id: c.id,
          name: c.name || '',
          short: c.symbolicName || c.nameForURL || '',
          logo: c.id ? LOGO + c.id : '',
          p: Number(r.gamePlayed) || 0,
          w: Number(r.gamesWon) || 0,
          d: Number(r.gamesEven) || 0,
          l: Number(r.gamesLost) || 0,
          gf: Number(r.for) || 0,
          ga: Number(r.against) || 0,
          pts: Number(r.points) || 0,
          form: formOf(r, c.id),
        };
      }).filter((r) => r.id).sort((a, b) => a.rank - b.rank);
    } catch (e) { logw('[predict] standings ' + e.message); }
    const row = { at: Date.now(), teams, rows };
    tableCache.set(key, row);
    diskWrite('table-' + key + '.json', { at: row.at, teams: [...teams.entries()], rows });
    return row;
  }
  const standings = async (competitionId) => (await loadTable(competitionId)).teams;

  /* ---------- مباريات اليوم ---------- */
  async function buildDay(day) {
    const hit = dayCache.get(day);
    if (hit && Date.now() - hit.at < DAY_TTL) return hit;
    const d = new Date(day + 'T00:00:00Z');
    const body = await getJson(`${FEED}/games/allscores/?appTypeId=5&langId=1&timezoneName=UTC&userCountryId=1&sports=1&startDate=${dmy(d)}&endDate=${dmy(d)}`);
    const games = Array.isArray(body.games) ? body.games : [];
    const comps = new Map((body.competitions || []).map((c) => [c.id, c]));

    /* أعلى البطولات شعبية */
    const counts = new Map();
    games.forEach((g) => counts.set(g.competitionId, (counts.get(g.competitionId) || 0) + 1));
    const chosen = [...counts.keys()]
      .map((id) => comps.get(id) || { id })
      .sort((a, b) => (Number(b.popularityRank) || 0) - (Number(a.popularityRank) || 0))
      .slice(0, MAX_LEAGUES);

    const leagues = [];
    const matches = [];
    for (const comp of chosen) {
      const teams = await standings(comp.id);
      const name = LEAGUE_AR[comp.name] || comp.name || 'بطولة';
      const list = games.filter((g) => g.competitionId === comp.id);
      leagues.push({ id: String(comp.id), name, logo: comp.imageVersion ? `https://imagecache.365scores.com/image/upload/f_png,w_40,h_40,c_limit,q_auto:eco/v1/Competitions/${comp.id}` : '', count: list.length });
      for (const g of list) {
        const hc = g.homeCompetitor || {}, ac = g.awayCompetitor || {};
        if (!hc.id || !ac.id) continue;
        const sg = Number(g.statusGroup) || 0;
        const status = sg === 4 ? 'ft' : sg === 3 ? 'live' : 'pre';
        const minute = Number(g.gameTime) || 0;
        const model = matchModel(teams, hc.id, ac.id, status === 'live' ? [Number(hc.score) || 0, Number(ac.score) || 0] : null, status === 'live' ? minute : undefined);
        const id = 'g:' + g.id;
        matches.push({
          id,
          leagueId: String(comp.id),
          league: name,
          leagueShort: comp.shortName || '',
          kickoff: Date.parse(g.startTime),
          status,
          minute: g.gameTimeDisplay || (status === 'live' ? String(minute) + "'" : ''),
          minuteNum: status === 'live' ? minute : null,
          phase: String(g.statusText || ''),
          score: status === 'pre' ? null : [Number(hc.score) || 0, Number(ac.score) || 0],
          home: { id: hc.id, name: hc.name, short: hc.symbolicName || hc.shortName || '', logo: LOGO + hc.id },
          away: { id: ac.id, name: ac.name, short: ac.symbolicName || ac.shortName || '', logo: LOGO + ac.id },
          probs: { home: +model.probs.home.toFixed(4), draw: +model.probs.draw.toFixed(4), away: +model.probs.away.toFixed(4) },
          totals: model.totals.map((t) => ({ line: t.line, p: +t.p.toFixed(4) })),
          scores: model.scores.map((s) => ({ s: s.s, p: +s.p.toFixed(4) })),
          xg: { home: +model.xg.home.toFixed(2), away: +model.xg.away.toFixed(2) },
          known: model.known,
        });
        pushHistory(id, model.probs);
      }
    }
    matches.sort((a, b) => a.kickoff - b.kickoff);
    const row = { at: Date.now(), leagues, matches };
    dayCache.set(day, row);
    return row;
  }

  /* ---------- سيولة كل مباراة (المحصّل من المستخدمين) — استعلام واحد مخزَّن ٦٠ ثانية ---------- */
  let volAt = 0; let volMap = new Map();
  async function liquidityMap() {
    if (!db) return volMap;
    if (Date.now() - volAt < 60000) return volMap;
    volAt = Date.now();
    try {
      const [rows] = await db.query(
        "SELECT match_id, SUM(CASE WHEN kind = 'buy' THEN amount ELSE -amount END) AS v FROM predict_trades GROUP BY match_id");
      const m = new Map();
      rows.forEach((r) => m.set(String(r.match_id), Math.max(0, +r.v || 0)));
      volMap = m;
    } catch (e) { logw('[predict] vol ' + e.message); }
    return volMap;
  }
  function attachVol(list, map) {
    list.forEach((m) => {
      const v = map.get(String(m.id)) || 0;
      m.vol = Math.round(v * 100) / 100;
    });
  }

  /* ---------- ميل السوق من الطلب الحقيقي ----------
     السعر ما بيتحرّك من الفراغ: بيتحرّك مع صافي طلب اللاعبين على المباراة.
     كل ما يشتري الناس على فريق، سعره يغلى شوي وسعر الثاني يرخص — بس بحد
     أقصى ±٣ نقاط، ومحسوب من مراكز حقيقية (predict_positions) مش أرقام عشوائية. */
  let expAt = 0; let expMap = new Map();
  async function exposureMap() {
    if (!db) return expMap;
    if (Date.now() - expAt < 45000) return expMap;
    expAt = Date.now();
    try {
      const [rows] = await db.query(
        "SELECT match_id, pick, SUM(cost) AS c FROM predict_positions WHERE settled = 0 AND pick IN ('home','draw','away') GROUP BY match_id, pick");
      const m = new Map();
      rows.forEach((r) => {
        const id = String(r.match_id);
        const e = m.get(id) || { home: 0, away: 0 };
        if (r.pick === 'home') e.home = +r.c || 0;
        else if (r.pick === 'away') e.away = +r.c || 0;
        m.set(id, e);
      });
      expMap = m;
    } catch (e) { logw('[predict] exposure ' + e.message); }
    return expMap;
  }
  function skewOf(e) {
    if (!e) return 0;
    const h = Number(e.home) || 0, a = Number(e.away) || 0, tot = h + a;
    if (tot <= 0) return 0;
    return clamp(0.03 * (h - a) / (tot + 20), -0.03, 0.03);
  }
  function skewProbs(base, s) {
    if (!s) return base;
    const h = clamp(base.home + s, 0.02, 0.96);
    const a = clamp(base.away - s, 0.02, 0.96);
    const sum = h + a + base.draw || 1;
    return { home: h / sum, draw: base.draw / sum, away: a / sum };
  }
  /* تحديث سعر المباريات الجارية مع الوقت (دقيقة حقيقية + النتيجة الحالية) */
  function repriceLive(m) {
    if (m.status !== 'live' || !Array.isArray(m.score) || !m.xg) return null;
    if (/halftime|بين الشوطين/i.test(String(m.phase || ''))) return null;
    let mm = clamp((Date.now() - m.kickoff) / 60000, 1, 95);
    if (Number.isFinite(Number(m.minuteNum))) mm = Math.max(mm, Number(m.minuteNum));
    const remain = clamp((90 - mm) / 90, 0.02, 1);
    const r = outcomeFrom(m.xg.home * remain, m.xg.away * remain, m.score[0], m.score[1]);
    const sum = r.ph + r.pd + r.pa || 1;
    return { home: r.ph / sum, draw: r.pd / sum, away: r.pa / sum, minute: Math.round(mm), over: r.over, scores: r.scores };
  }
  /* نضبط أسعار قائمة مباريات: أساس النموذج + ميل الطلب */
  function syncProbs(list, exp) {
    list.forEach((m) => {
      if (!m.base) m.base = { home: m.probs.home, draw: m.probs.draw, away: m.probs.away };
      m.probs = skewProbs(m.base, skewOf(exp.get(String(m.id))));
    });
  }
  /* عيّنة كل ٩٠ ثانية: تكتب نقطة بالتاريخ لكل مباراة (بلا أي طلب للمصدر) */
  async function sampleHistory() {
    if (!dayCache.size) return;
    const exp = await exposureMap();
    for (const row of dayCache.values()) {
      for (const m of row.matches) {
        if (m.status === 'ft') continue;
        const live = repriceLive(m);
        if (live) {
          m.base = { home: live.home, draw: live.draw, away: live.away };
          m.minuteNum = live.minute;
          m.minute = live.minute + "'";
          m.totals = m.totals.map((t) => ({ line: t.line, p: +live.over[t.line].toFixed(4) }));
        }
        const p = skewProbs(m.base || m.probs, skewOf(exp.get(String(m.id))));
        m.probs = p;
        pushHistory(m.id, p);
      }
    }
  }
  const sampleTimer = setInterval(() => { sampleHistory().catch(() => { }); }, 90000);
  sampleTimer.unref?.();

  /* ---------- الأسعار ---------- */
  function priceBoard(m) {
    const out = [];
    ['home', 'draw', 'away'].forEach((k) => {
      const p = m.probs[k];
      out.push({ pick: k, label: LABEL[k].replace('{home}', m.home.name).replace('{away}', m.away.name), p, ask: ask(p), bid: bid(p) });
    });
    m.totals.forEach((t) => {
      out.push({ pick: 'over:' + t.line, label: 'أكثر من ' + t.line + ' هدف', p: t.p, ask: ask(t.p), bid: bid(t.p) });
      out.push({ pick: 'under:' + t.line, label: 'أقل من ' + t.line + ' هدف', p: 1 - t.p, ask: ask(1 - t.p), bid: bid(1 - t.p) });
    });
    m.scores.slice(0, 6).forEach((s) => {
      out.push({ pick: 'score:' + s.s, label: 'النتيجة ' + s.s, p: s.p, ask: ask(s.p), bid: bid(s.p) });
    });
    return out;
  }
  const findPick = (m, pick) => priceBoard(m).find((x) => x.pick === pick) || null;

  /* ---------- المحفظة ---------- */
  let paperBalance = 1000;
  const hasStore = () => !!(store && typeof store.applyDeltas === 'function');
  function storeBalance(userId) {
    try {
      const u = store.findUserById ? store.findUserById(String(userId)) : null;
      return u && u.balances ? Number(u.balances.USDT) || 0 : 0;
    } catch (_) { return 0; }
  }
  async function walletMove(userId, delta) {
    /* الدفتر الحيّ (store) هو مصدر الرصيد الرسمي بالمنصّة — نمرّ منه أولاً
       حتى تُسجَّل الحركة بالمزامنة ودفتر الأستاذ تلقائياً. */
    if (hasStore()) {
      let u = null;
      try {
        u = store.applyDeltas(String(userId), { USDT: delta });
      } catch (e) {
        const m = String(e && e.message || '');
        if (/balance|negative|insufficient|سالب|رصيد/i.test(m)) throw Object.assign(new Error('insufficient'), { code: 'insufficient' });
        throw e;
      }
      if (!u) throw Object.assign(new Error('wallet_locked'), { code: 'wallet_locked' });
      return Number((u.balances || {}).USDT) || 0;
    }
    if (!db) { paperBalance += delta; return paperBalance; }
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT balance FROM wallets WHERE user_id = ? AND currency = ? FOR UPDATE', [userId, 'USDT']);
      if (!rows.length) throw Object.assign(new Error('no_wallet'), { code: 'no_wallet' });
      const bal = Number(rows[0].balance);
      if (delta < 0 && bal + delta < 0) throw Object.assign(new Error('insufficient'), { code: 'insufficient' });
      await conn.query('UPDATE wallets SET balance = balance + ?, updated_at = NOW() WHERE user_id = ? AND currency = ?', [delta, userId, 'USDT']);
      await conn.commit();
      return bal + delta;
    } catch (e) { try { await conn.rollback(); } catch (_) { } throw e; } finally { conn.release(); }
  }
  async function walletBalance(userId) {
    if (hasStore()) return storeBalance(userId);
    if (!db) return paperBalance;
    try {
      const [rows] = await db.query('SELECT balance FROM wallets WHERE user_id = ? AND currency = ?', [userId, 'USDT']);
      return rows.length ? Number(rows[0].balance) : 0;
    } catch (_) { return 0; }
  }

  /* ---------- الجداول ---------- */
  let ready = null;
  function ensureTables() {
    if (!db) return Promise.resolve();
    if (ready) return ready;
    ready = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS predict_positions (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        match_id VARCHAR(64) NOT NULL,
        match_title VARCHAR(200) NOT NULL,
        kickoff BIGINT NOT NULL DEFAULT 0,
        pick VARCHAR(40) NOT NULL,
        pick_label VARCHAR(140) NOT NULL,
        side VARCHAR(4) NOT NULL,
        shares DECIMAL(24,6) NOT NULL DEFAULT 0,
        cost DECIMAL(24,6) NOT NULL DEFAULT 0,
        settled TINYINT NOT NULL DEFAULT 0,
        payout DECIMAL(24,6) NOT NULL DEFAULT 0,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL,
        KEY uq_pos (user_id, match_id, pick, side),
        KEY idx_open (settled, match_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      try { await db.query('ALTER TABLE predict_trades ADD COLUMN fee DECIMAL(18,6) NOT NULL DEFAULT 0'); } catch (_) { }
      await db.query(`CREATE TABLE IF NOT EXISTS predict_trades (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        match_id VARCHAR(64) NOT NULL,
        match_title VARCHAR(200) NOT NULL,
        pick_label VARCHAR(140) NOT NULL,
        side VARCHAR(4) NOT NULL,
        kind VARCHAR(8) NOT NULL,
        price DECIMAL(10,4) NOT NULL,
        shares DECIMAL(24,6) NOT NULL,
        amount DECIMAL(24,6) NOT NULL,
        created_at BIGINT NOT NULL,
        fee DECIMAL(18,6) NOT NULL DEFAULT 0,
        KEY idx_user (user_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch((e) => { ready = null; throw e; });
    return ready;
  }

  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');
  const mapPos = (r) => ({
    id: Number(r.id), matchId: r.match_id, title: r.match_title, pick: r.pick, pickLabel: r.pick_label,
    side: r.side, shares: +r.shares, cost: +r.cost, avg: +r.shares > 0 ? +r.cost / +r.shares : 0,
    kickoff: Number(r.kickoff) || 0, settled: !!r.settled, payout: +r.payout || 0,
  });
  const mapTrade = (r) => ({ id: Number(r.id), matchId: r.match_id, title: r.match_title, pickLabel: r.pick_label, side: r.side, kind: r.kind, price: +r.price, shares: +r.shares, amount: +r.amount, at: Number(r.created_at) });

  /* ---------- المسارات ---------- */
  /* تُرجع حزمة صغيرة فقط: عدد محدود من المباريات لكل بطولة.
     الباقي يُطلب عند وصول المستخدم إليه فعلياً (viewport) → بيانات أقل بكثير. */
  const chunkOf = (list, per) => list.slice(0, per);
  app.get('/api/predict/matches', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=15');
    const day = String(req.query.day || dayKey(new Date())).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ ok: false, error: 'bad_day' });
    const per = Math.max(1, Math.min(8, Number(req.query.per) || 2));
    try {
      const data = await buildDay(day);
      const only = String(req.query.league || 'all');
      const q = String(req.query.q || '').trim().toLowerCase();
      let pool = data.matches;
      if (only !== 'all') pool = pool.filter((m) => m.leagueId === only);
      if (q) pool = pool.filter((m) => (m.home.name + ' ' + m.away.name + ' ' + m.league).toLowerCase().includes(q));
      const groups = new Map();
      pool.forEach((m) => { if (!groups.has(m.leagueId)) groups.set(m.leagueId, []); groups.get(m.leagueId).push(m); });
      const out = [];
      data.leagues.forEach((l) => {
        const list = groups.get(l.id) || [];
        if (!list.length) return;
        const take = q ? Math.min(list.length, 12) : Math.min(list.length, per);
        out.push({ id: l.id, name: l.name, logo: l.logo, count: list.length, shown: take, matches: chunkOf(list, take) });
      });
      const flat = [];
      out.forEach((l) => { l.matches.forEach((m) => flat.push(m)); });
      if (!req.query.nologo) await verifyLogos(flat);
      attachVol(flat, await liquidityMap());
      syncProbs(flat, await exposureMap());
      res.json({ ok: true, day, leagues: out, matches: flat, total: pool.length, per, asOf: data.at });
    } catch (e) {
      logw('[predict] day ' + e.message);
      res.status(503).json({ ok: false, error: 'feed_unavailable' });
    }
  });

  /* باقي مباريات بطولة واحدة — يُطلب فقط لمّا يوصل المستخدم لآخر القسم. */
  app.get('/api/predict/league', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=15');
    const day = String(req.query.day || dayKey(new Date())).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return res.status(400).json({ ok: false, error: 'bad_day' });
    const id = String(req.query.id || '').replace(/[^0-9]/g, '').slice(0, 10);
    if (!id) return res.status(400).json({ ok: false, error: 'bad_league' });
    const offset = Math.max(0, Math.min(200, Number(req.query.offset) || 0));
    const limit = Math.max(1, Math.min(8, Number(req.query.limit) || 3));
    try {
      const data = await buildDay(day);
      const list = data.matches.filter((m) => m.leagueId === id);
      const slice = list.slice(offset, offset + limit);
      await verifyLogos(slice);
      attachVol(slice, await liquidityMap());
      syncProbs(slice, await exposureMap());
      res.json({ ok: true, day, leagueId: id, matches: slice, count: list.length, hasMore: offset + limit < list.length, asOf: data.at });
    } catch (e) {
      res.status(503).json({ ok: false, error: 'feed_unavailable' });
    }
  });

  app.get('/api/predict/match/:id', async (req, res) => {
    noStore(res);
    const id = String(req.params.id || '').slice(0, 40);
    try {
      let match = null;
      for (const row of dayCache.values()) { const hit = row.matches.find((m) => m.id === id); if (hit) { match = hit; break; } }
      if (!match) return res.status(404).json({ ok: false, error: 'not_found' });
      const cached = matchCache.get(id);
      if (!cached || Date.now() - cached.at > MATCH_TTL) {
        try {
          /* تحديث سريع: نعيد بناء اليوم المخزَّن فقط إذا كانت المباراة جارية/قريبة */
          if (match.status === 'live') {
            const day = dayKey(new Date(match.kickoff));
            dayCache.delete(day);
            const fresh = await buildDay(day);
            match = fresh.matches.find((m) => m.id === id) || match;
          }
        } catch (_) { }
        matchCache.set(id, { at: Date.now(), match });
      } else match = cached.match;
      try { await verifyLogos([match]); } catch (_) { }
      syncProbs([match], await exposureMap());
      pushHistory(id, match.probs);
      res.json({ ok: true, match, board: priceBoard(match), history: history.get(id) || [], asOf: Date.now() });
    } catch (e) {
      res.status(503).json({ ok: false, error: 'match_unavailable' });
    }
  });

  /* ---------- ترتيب الدوري لصفحة المباراة: نفس كاش الجدول، صفر طلبات إضافية ---------- */
  app.get('/api/predict/table/:leagueId', async (req, res) => {
    res.setHeader('Cache-Control', 'private, max-age=900');
    const id = String(req.params.leagueId || '').replace(/[^0-9]/g, '').slice(0, 10);
    if (!id) return res.status(400).json({ ok: false, error: 'bad_league' });
    try {
      const t = await loadTable(id);
      res.json({ ok: true, leagueId: id, rows: t.rows, asOf: t.at });
    } catch (e) {
      logw('[predict] table ' + e.message);
      res.status(503).json({ ok: false, error: 'table_unavailable' });
    }
  });

  /* ---------- حركة الاحتمالات: طلب واحد مُختنق لكل الموقع ---------- */
  let liveAt = 0, liveJob = null;
  const LIVE_EVERY = 45000;
  async function liveRefresh(day) {
    if (liveJob) return liveJob;
    if (Date.now() - liveAt < LIVE_EVERY) return null;
    liveAt = Date.now();
    liveJob = (async () => {
      try { dayCache.delete(day); return await buildDay(day); }
      catch (e) { logw('[predict] live ' + e.message); return null; }
      finally { liveJob = null; }
    })();
    return liveJob;
  }
  app.get('/api/predict/moves', async (req, res) => {
    noStore(res);
    const ids = String(req.query.ids || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 24);
    if (!ids.length) return res.json({ ok: true, moves: {}, asOf: Date.now() });
    try {
      let pool = [];
      for (const row of dayCache.values()) pool = pool.concat(row.matches);
      const found = pool.filter((m) => ids.includes(m.id));
      const hasLive = found.some((m) => m.status === 'live');
      if (hasLive || Date.now() - liveAt > LIVE_EVERY) {
        const anyDay = found.length ? dayKey(new Date(found[0].kickoff)) : dayKey(new Date());
        await liveRefresh(anyDay);
      }
      pool = [];
      for (const row of dayCache.values()) pool = pool.concat(row.matches);
      const moves = {};
      ids.forEach((id) => {
        const m = pool.find((x) => x.id === id);
        if (m) moves[id] = { h: m.probs.home, d: m.probs.draw, a: m.probs.away, sc: m.score, st: m.status, mi: m.minute, xg: m.xg };
      });
      res.json({ ok: true, moves, asOf: Date.now() });
    } catch (e) {
      res.status(503).json({ ok: false, error: 'moves_unavailable' });
    }
  });

  /* ---------- تقرير أرباح وخسائر لمراكز التوقعات ---------- */
  app.get('/api/predict/report', requireUser, async (req, res) => {
    noStore(res);
    const uid = String(req.user?.id ?? req.userId ?? '');
    if (!uid) return res.status(401).json({ ok: false, error: 'unauthorized' });
    try {
      await ensureTables();
      const balance = await walletBalance(uid);
      const out = {
        ok: true, at: Date.now(), balance,
        totals: { buys: 0, sells: 0, settlements: 0, net: 0, openCost: 0, openShares: 0, positions: 0, open: 0, settled: 0, won: 0, lost: 0 },
        rows: [],
      };
      if (!db) return res.json(out);
      const [agg] = await db.query(
        'SELECT kind, SUM(amount) AS amt, COUNT(*) AS n FROM predict_trades WHERE user_id = ? GROUP BY kind', [uid]);
      agg.forEach((r) => { if (r.kind === 'buy') out.totals.buys = +r.amt || 0; else if (r.kind === 'sell') out.totals.sells = +r.amt || 0; });
      const [pos] = await db.query(
        'SELECT * FROM predict_positions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200', [uid]);
      pos.forEach((r) => {
        const shares = +r.shares || 0, cost = +r.cost || 0, payout = +r.payout || 0;
        out.totals.positions += 1;
        if (+r.settled === 1) {
          out.totals.settled += 1; out.totals.settlements += payout;
          if (payout > 0) out.totals.won += 1; else out.totals.lost += 1;
        } else {
          out.totals.open += 1; out.totals.openCost += cost; out.totals.openShares += shares;
        }
      });
      out.totals.net = out.totals.settlements + out.totals.sells - out.totals.buys;
      out.rows = pos.slice(0, 60).map((r) => {
        const p = mapPos(r);
        return { title: p.title, pickLabel: p.pickLabel, side: p.side, shares: p.shares, cost: p.cost, settled: p.settled, payout: p.payout, pnl: p.settled ? +(p.payout - p.cost).toFixed(2) : 0, kickoff: p.kickoff };
      });
      res.json(out);
    } catch (e) {
      logw('[predict] report ' + e.message);
      res.status(500).json({ ok: false, error: 'report_failed' });
    }
  });

  /* ============================================================
     لوحة الأدمن: نتائج التوقعات، الأرباح، العمولات، خسائر المستخدمين
     • حماية بنفس توكن الأدمن الموجود عندك (store.isAdminToken) — بلا تعديل server.js.
     • استعلامات تجميعية واحدة لكل جدول، مخزَّنة ٢٠ ثانية → صفر حمل على الاستضافة.
     ============================================================ */
  function isAdminReq(req) {
    if (!store || typeof store.isAdminToken !== 'function') return false;
    let tok = '';
    const h = String((req.headers && req.headers.authorization) || '');
    if (/^bearer /i.test(h)) tok = h.slice(7).trim();
    if (!tok) tok = String((req.headers && req.headers['x-admin-token']) || '');
    if (!tok && req.query && req.query.token) tok = String(req.query.token);
    try { return !!tok && !!store.isAdminToken(tok); } catch (e) { return false; }
  }
  const adminOnly = (req, res, next) => (isAdminReq(req) ? next() : res.status(401).json({ ok: false, error: 'unauthorized' }));

  let admAt = 0, admData = null;
  async function adminSummary(force) {
    if (!force && admData && Date.now() - admAt < 20000) return admData;
    const out = {
      ok: true, at: Date.now(), demo: !db,
      totals: { liquidity: 0, buys: 0, sells: 0, payout: 0, net: 0, cash: 0, fees: 0, openHeld: 0, loss: 0, profit: 0, positions: 0, settled: 0, open: 0, users: 0 },
      matches: [], users: [], days: [],
    };
    if (!db) { admAt = Date.now(); admData = out; return out; }
    try {
      await ensureTables();
      const [T] = await db.query(`SELECT match_id, MAX(match_title) AS title,
          SUM(CASE WHEN kind = 'buy' THEN amount ELSE 0 END) AS buys,
          SUM(CASE WHEN kind = 'sell' THEN amount ELSE 0 END) AS sells,
          SUM(CASE WHEN kind = 'buy' THEN fee ELSE 0 END) AS fees,
          COUNT(*) AS trades
        FROM predict_trades GROUP BY match_id`);
      const [P] = await db.query(`SELECT match_id, MAX(kickoff) AS kickoff, COUNT(*) AS pos,
          SUM(settled = 1) AS settled,
          SUM(CASE WHEN settled = 1 THEN payout ELSE 0 END) AS payout,
          SUM(CASE WHEN settled = 1 AND payout = 0 THEN cost ELSE 0 END) AS lossCost,
          SUM(CASE WHEN settled = 1 AND payout > 0 THEN payout - cost ELSE 0 END) AS profitPaid,
          SUM(CASE WHEN settled = 0 THEN cost ELSE 0 END) AS openCost
        FROM predict_positions GROUP BY match_id`);
      const [U] = await db.query(`SELECT user_id, COUNT(*) AS pos,
          SUM(CASE WHEN settled = 0 THEN cost ELSE 0 END) AS openCost,
          SUM(CASE WHEN settled = 1 AND payout > 0 THEN payout - cost ELSE 0 END) AS profit,
          SUM(CASE WHEN settled = 1 AND payout = 0 THEN cost ELSE 0 END) AS loss
        FROM predict_positions GROUP BY user_id ORDER BY (profit + loss) DESC LIMIT 200`);
      const [D] = await db.query(`SELECT DATE(FROM_UNIXTIME(created_at / 1000)) AS d,
          SUM(CASE WHEN kind = 'buy' THEN amount ELSE 0 END) AS buys,
          SUM(CASE WHEN kind = 'sell' THEN amount ELSE 0 END) AS sells,
          SUM(CASE WHEN kind = 'buy' THEN fee ELSE 0 END) AS fees
        FROM predict_trades GROUP BY d ORDER BY d DESC LIMIT 30`);

      const map = new Map();
      const rowOf = (id) => {
        const k = String(id);
        if (!map.has(k)) map.set(k, { id: k, title: '', league: '', kickoff: 0, status: 'unknown', buys: 0, sells: 0, fees: 0, payout: 0, positions: 0, open: 0, settled: 0, loss: 0, profit: 0 });
        return map.get(k);
      };
      const liveMeta = new Map();
      for (const day of dayCache.values()) day.matches.forEach((m) => liveMeta.set(m.id, m));

      T.forEach((r) => {
        const x = rowOf(r.match_id);
        x.title = r.title || x.title;
        x.buys = +r.buys || 0; x.sells = +r.sells || 0; x.fees = +r.fees || 0;
      });
      P.forEach((r) => {
        const x = rowOf(r.match_id);
        x.kickoff = Number(r.kickoff) || x.kickoff;
        x.positions = +r.pos || 0;
        x.settled = +r.settled || 0;
        x.open = Math.max(0, x.positions - x.settled);
        x.payout = +r.payout || 0;
        x.loss = +r.lossCost || 0;
        x.profit = +r.profitPaid || 0;
        x.openCost = +r.openCost || 0;
      });
      map.forEach((x) => {
        const meta = liveMeta.get(x.id);
        if (meta) {
          x.title = x.title || (meta.home.name + ' - ' + meta.away.name);
          x.league = meta.league || '';
          x.status = meta.status;
          x.score = meta.score;
          x.minute = meta.minute;
          x.kickoff = x.kickoff || meta.kickoff;
        }
        x.liquidity = Math.max(0, +(x.buys - x.sells).toFixed(2));
        x.cash = +(x.liquidity - x.payout).toFixed(2);
        x.net = +((x.loss || 0) - (x.profit || 0)).toFixed(2);
        if (!x.openCost) x.openCost = 0;
      });

      out.matches = [...map.values()].sort((a, b) => (b.kickoff || 0) - (a.kickoff || 0)).slice(0, 300);
      out.users = U.map((r) => ({
        user: String(r.user_id),
        positions: +r.pos || 0,
        open: +r.openCost || 0,
        profit: +r.profit || 0,
        loss: +r.loss || 0,
        net: +((+r.loss || 0) - (+r.profit || 0)).toFixed(2),
      }));
      out.days = D.map((r) => ({ day: String(r.d || ''), buys: +r.buys || 0, sells: +r.sells || 0, fees: +r.fees || 0 }));
      const t = out.totals;
      out.matches.forEach((x) => {
        t.buys += x.buys; t.sells += x.sells; t.payout += x.payout;
        t.fees += x.fees; t.positions += x.positions; t.settled += x.settled;
        t.loss += x.loss; t.profit += x.profit; t.openHeld += (x.openCost || 0);
      });
      t.liquidity = +(t.buys - t.sells).toFixed(2);
      t.cash = +(t.liquidity - t.payout).toFixed(2);
      t.net = +(t.loss - t.profit).toFixed(2);
      t.open = Math.max(0, t.positions - t.settled);
      t.users = out.users.length;
      admAt = Date.now(); admData = out;
      return out;
    } catch (e) {
      logw('[predict] admin ' + e.message);
      throw e;
    }
  }

  app.get('/api/predict/admin/summary', adminOnly, async (req, res) => {
    noStore(res);
    try { res.json(await adminSummary(String(req.query.refresh || '') === '1')); }
    catch (e) { res.status(500).json({ ok: false, error: 'admin_failed' }); }
  });

  app.get('/api/predict/me', requireUser, async (req, res) => {
    noStore(res);
    const uid = String(req.user?.id ?? req.userId ?? '');
    if (!uid) return res.status(401).json({ ok: false, error: 'unauthorized' });
    try {
      await ensureTables();
      const balance = await walletBalance(uid);
      if (!db) return res.json({ ok: true, balance, positions: [], trades: [] });
      const [pos] = await db.query('SELECT * FROM predict_positions WHERE user_id = ? AND settled = 0 ORDER BY updated_at DESC LIMIT 60', [uid]);
      const [tre] = await db.query('SELECT * FROM predict_trades WHERE user_id = ? ORDER BY id DESC LIMIT 30', [uid]);
      res.json({ ok: true, balance, positions: pos.map(mapPos), trades: tre.map(mapTrade) });
    } catch (e) {
      logw('[predict] me ' + e.message);
      res.status(500).json({ ok: false, error: 'me_failed' });
    }
  });

  app.post('/api/predict/order', requireUser, async (req, res) => {
    noStore(res);
    const uid = String(req.user?.id ?? req.userId ?? '');
    const { id, pick, side } = req.body || {};
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    if (!uid) return res.status(401).json({ ok: false, error: 'unauthorized' });
    if (!id || !pick || !['yes', 'no'].includes(side)) return res.status(400).json({ ok: false, error: 'bad_request' });
    if (!Number.isFinite(amount) || amount < 1 || amount > 10000) return res.status(400).json({ ok: false, error: 'bad_amount' });
    try {
      await ensureTables();
      let match = null;
      for (const row of dayCache.values()) { const hit = row.matches.find((m) => m.id === id); if (hit) { match = hit; break; } }
      if (!match) return res.status(404).json({ ok: false, error: 'match_not_found' });
      if (match.status === 'ft') return res.status(409).json({ ok: false, error: 'match_finished' });
      const row = findPick(match, String(pick));
      if (!row) return res.status(400).json({ ok: false, error: 'bad_pick' });
      const price = side === 'yes' ? row.ask : ask(1 - row.p);
      const shares = +(amount / price).toFixed(6);
      const title = match.home.name + ' - ' + match.away.name;
      const now = Date.now();
      await walletMove(uid, -amount);
      if (db) {
        await db.query(`INSERT INTO predict_positions (user_id, match_id, match_title, kickoff, pick, pick_label, side, shares, cost, settled, payout, created_at, updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?)
          ON DUPLICATE KEY UPDATE shares = shares + VALUES(shares), cost = cost + VALUES(cost), updated_at = VALUES(updated_at)`,
          [uid, id, title.slice(0, 200), match.kickoff, pick, row.label.slice(0, 140), side, shares, amount, now, now]);
        const fee = Math.max(0, +(amount - shares * row.p).toFixed(6));
        await db.query('INSERT INTO predict_trades (user_id, match_id, match_title, pick_label, side, kind, price, shares, amount, fee, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
          [uid, id, title.slice(0, 200), row.label.slice(0, 140), side, 'buy', price, shares, amount, fee, now]);
      }
      res.json({ ok: true, price, shares, amount, balance: await walletBalance(uid) });
    } catch (e) {
      const code = e && e.code;
      if (code === 'insufficient') return res.status(400).json({ ok: false, error: 'insufficient' });
      if (code === 'no_wallet') return res.status(409).json({ ok: false, error: 'no_wallet' });
      if (code === 'wallet_locked') return res.status(409).json({ ok: false, error: 'wallet_busy' });
      logw('[predict] order ' + e.message);
      res.status(500).json({ ok: false, error: 'order_failed' });
    }
  });

  app.post('/api/predict/sell', requireUser, async (req, res) => {
    noStore(res);
    const uid = String(req.user?.id ?? req.userId ?? '');
    const posId = Number(req.body?.positionId);
    const shares = Number(req.body?.shares);
    if (!uid || !posId || !Number.isFinite(shares) || shares <= 0) return res.status(400).json({ ok: false, error: 'bad_request' });
    if (!db) return res.status(409).json({ ok: false, error: 'db_required' });
    try {
      await ensureTables();
      const [rows] = await db.query('SELECT * FROM predict_positions WHERE id = ? AND user_id = ? AND settled = 0', [posId, uid]);
      if (!rows.length) return res.status(404).json({ ok: false, error: 'position_not_found' });
      const pos = rows[0];
      const open = +pos.shares;
      if (shares > open + 1e-9) return res.status(400).json({ ok: false, error: 'too_many_shares' });
      let match = null;
      for (const row of dayCache.values()) { const hit = row.matches.find((m) => m.id === pos.match_id); if (hit) { match = hit; break; } }
      if (!match) return res.status(409).json({ ok: false, error: 'price_unavailable' });
      const pr = findPick(match, pos.pick);
      if (!pr) return res.status(409).json({ ok: false, error: 'price_unavailable' });
      const price = pos.side === 'yes' ? pr.bid : bid(1 - pr.p);
      const amount = +(shares * price).toFixed(2);
      const costPart = +(open > 0 ? (+pos.cost) * (shares / open) : 0).toFixed(2);
      await db.query('UPDATE predict_positions SET shares = shares - ?, cost = GREATEST(cost - ?, 0), updated_at = ? WHERE id = ?', [shares, costPart, Date.now(), posId]);
      await db.query('INSERT INTO predict_trades (user_id, match_id, match_title, pick_label, side, kind, price, shares, amount, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [uid, pos.match_id, pos.match_title, pos.pick_label, pos.side, 'sell', price, shares, amount, Date.now()]);
      const balance = await walletMove(uid, amount);
      res.json({ ok: true, amount, price, balance });
    } catch (e) {
      logw('[predict] sell ' + e.message);
      res.status(500).json({ ok: false, error: 'sell_failed' });
    }
  });

  /* ---------- التسوية بعد نهاية المباراة ---------- */
  async function settleOnce() {
    if (!db) return;
    try {
      await ensureTables();
      const [rows] = await db.query('SELECT DISTINCT match_id FROM predict_positions WHERE settled = 0 LIMIT 40');
      for (const r of rows) {
        const id = r.match_id;
        let match = null;
        for (const dayRow of dayCache.values()) { const hit = dayRow.matches.find((m) => m.id === id); if (hit) { match = hit; break; } }
        if (!match) {
          const day = dayKey(new Date());
          for (const d of [-1, 0, 1]) {
            const dt = new Date(Date.now() + d * 86400000);
            try { const row = await buildDay(dayKey(dt)); const hit = row.matches.find((m) => m.id === id); if (hit) { match = hit; break; } } catch (_) { }
          }
        }
        if (!match || match.status !== 'ft' || !match.score) continue;
        const [h, a] = match.score;
        const [pos] = await db.query('SELECT * FROM predict_positions WHERE match_id = ? AND settled = 0', [id]);
        for (const p of pos) {
          let won = false;
          const pick = String(p.pick);
          if (pick === 'home') won = h > a;
          else if (pick === 'draw') won = h === a;
          else if (pick === 'away') won = a > h;
          else if (pick.startsWith('over:')) won = h + a > Number(pick.slice(5));
          else if (pick.startsWith('under:')) won = h + a < Number(pick.slice(6));
          else if (pick.startsWith('score:')) won = (h + '-' + a) === pick.slice(6);
          const sideWin = (p.side === 'yes') === won;
          const payout = sideWin ? +(+p.shares).toFixed(2) : 0;
          if (payout > 0) { try { await walletMove(String(p.user_id), payout); } catch (e) { logw('[predict] payout ' + e.message); } }
          await db.query('UPDATE predict_positions SET settled = 1, payout = ?, updated_at = ? WHERE id = ?', [payout, Date.now(), p.id]);
        }
      }
    } catch (e) { logw('[predict] settle ' + e.message); }
  }
  const settleTimer = setInterval(settleOnce, SETTLE_EVERY);
  settleTimer.unref?.();

  return {
    settleOnce,
    stop() { clearInterval(settleTimer); clearInterval(histTimer); },
    get stats() { return { days: dayCache.size, tables: tableCache.size, matches: [...dayCache.values()].reduce((n, d) => n + d.matches.length, 0) }; },
  };
}
