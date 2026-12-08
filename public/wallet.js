// Wallet view — reads the REAL authenticated balance from the server.
//
// FIX: this page used to call /api/wallet/:userId (the demo PortfolioStore,
// which is a separate store that always starts at zero and takes the id from
// the URL). That is why it always showed $0.00 even after an admin credit.
// It now reads the logged-in user's real balances from /api/wallet/me (the
// same source the admin "liquidity" dashboard uses) and values them with live
// prices from /api/markets — so admin credits/transfers/trades show up here.

// ---- auth: the token is the source of identity, never the URL ----
const SESS = (() => { try { return JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; } catch (e) { return {}; } })();
const TOK = SESS.token || localStorage.getItem('apex_token') || '';

const money = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => `${n >= 0 ? '+' : ''}${Number(n || 0).toFixed(2)}%`;

function paint(el, text, positive) {
    const node = document.getElementById(el);
    if (!node) return;
    node.textContent = text;
    node.classList.remove('up', 'down');
    if (positive === true) node.classList.add('up');
    if (positive === false) node.classList.add('down');
}

async function load() {
    if (!TOK) { // not logged in — send the user to login
        document.getElementById('balance') && (document.getElementById('balance').textContent = money(0));
        return;
    }
    try {
        const res = await fetch('/api/wallet/summary', { cache:'no-store', headers: { Authorization: 'Bearer ' + TOK } });
        if (res.status===401) { location.replace('login.html?next=wallet.html'); return; }
        if (!res.ok) { paint('balance','غير متاح'); return; }
        const d = await res.json();
        if (d.ok!==true) { paint('balance','غير متاح'); return; }
        const total=d.totalUsd;
        paint('balance',total===null?'التقييم غير مكتمل':money(total));
        // 24-hour price change is not realized profit. Keep unknown prices explicit.
        let pnl24=0, complete=true;
        for (const [c,amt] of Object.entries(d.balances||{})) {
            const quote=d.prices?.[c];
            if (!quote || quote.price===null) { complete=false; continue; }
            const v=Number(amt)*quote.price,ch=Number(quote.pct)||0;
            if(ch && ch!==-100) pnl24+=v-v/(1+ch/100);
        }
        const base=Number(d.spotUsd)-pnl24;
        const p=base>0?pnl24/base*100:0;
        paint('totalPct',complete?pct(p):'—',complete?p>=0:undefined);
        paint('p24',complete?money(pnl24):'غير متاح',complete?pnl24>=0:undefined);
    } catch (e) { /* ignore transient errors */ }
}

// Presence heartbeat so the admin "active/online" flag is accurate while the
// user is simply viewing their wallet (does NOT touch balances server-side).
function syncSeen() {
    if (!TOK) return;
    try {
        fetch('/api/wallet/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + TOK },
        }).catch(() => {});
    } catch (e) {}
}

load();
setInterval(() => { if (!document.hidden) load(); }, 8000);   // لا طلبات في الخلفية
syncSeen();
setInterval(() => { if (!document.hidden) syncSeen(); }, 20000);
