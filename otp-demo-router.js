// Isolated UI demonstration. This router never issues an Apex login token.
import express from 'express';
import { randomBytes, randomInt } from 'node:crypto';

export function createDemoStore({ now = Date.now, code = () => String(randomInt(1000000)).padStart(6, '0') } = {}) {
  const records = new Map();
  function get(id) {
    for (const [key, value] of records) if (now() - value.created > 30 * 60 * 1000) records.delete(key);
    if (id && records.has(id)) return records.get(id);
    if (records.size >= 1000) records.delete(records.keys().next().value);
    const s = { id: randomBytes(24).toString('hex'), csrf: randomBytes(24).toString('hex'), created: now(), code: '', expires: 0, tries: 0, verified: false, issuedAt: 0 };
    records.set(s.id, s); return s;
  }
  function issue(s) {
    if (s.issuedAt && now() - s.issuedAt < 2000) return 'انتظر ثانيتين قبل طلب رمز جديد.';
    s.code = code(); s.expires = now() + 60000; s.tries = 3; s.verified = false; s.issuedAt = now();
    return 'الرمز الوهمي ظاهر أدناه. صلاحيته دقيقة واحدة.';
  }
  function verify(s, input) {
    if (!s.code || now() >= s.expires) { s.code = ''; return 'الرمز غير موجود أو انتهت صلاحيته؛ اطلب رمزاً جديداً.'; }
    if (s.tries <= 0) return 'انتهت المحاولات؛ اطلب رمزاً جديداً.';
    if (String(input || '').trim() !== s.code) { s.tries--; return 'الرمز غير صحيح. المحاولات المتبقية: ' + s.tries; }
    s.code = ''; s.expires = 0; s.tries = 0; s.verified = true;
    return 'نجح الدخول للحساب الوهمي فقط — لم يتم فتح أي حساب حقيقي.';
  }
  function reset(s) { s.code = ''; s.expires = 0; s.tries = 0; s.verified = false; s.csrf = randomBytes(24).toString('hex'); return 'تم إنهاء التجربة الوهمية.'; }
  return { get, issue, verify, reset };
}
const store = createDemoStore();
const router = express.Router();
router.use(express.urlencoded({ extended: false, limit: '1kb', inflate: false }));
function escape(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
export function renderDemo(s, message = '') {
  const form = (action, content) => `<form method="post" action="/demo-otp/${action}"><input type="hidden" name="csrf" value="${escape(s.csrf)}">${content}</form>`;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Apex — دخول تجريبي معزول</title><style>*{box-sizing:border-box}body{margin:0;background:#0b0e11;color:#eef2f6;font:16px Tahoma,Arial,sans-serif;line-height:1.8}main{max-width:540px;margin:36px auto;padding:20px}section{border:1px solid #303640;border-radius:18px;background:#141920;padding:22px}h1{font-size:24px;color:#f8d979;margin:0 0 16px}.warning{border-right:4px solid #f8d979;padding:12px;background:#242119}button,input{font:inherit;width:100%;border-radius:10px;padding:12px;margin:8px 0;border:1px solid #454b55}button{background:#f8d979;color:#171717;font-weight:bold;cursor:pointer}input{background:#0b0e11;color:#fff;text-align:center;direction:ltr}.code{font:32px monospace;direction:ltr;text-align:center;letter-spacing:6px;color:#f8d979;padding:18px;background:#0b0e11;border-radius:12px}.notice{color:#b8d3ff}.account{padding:16px;border:1px solid #0ecb81;border-radius:12px}a{color:#f8d979}small{color:#b7bec8}form{margin:12px 0}</style></head><body><main><section><h1>دخول تجريبي فقط</h1><p class="warning">حساب وهمي معزول، بدون بريد أو كلمة مرور أو أرصدة حقيقية. الرمز هنا للتجربة فقط ولا يصلح للدخول إلى Apex.</p><p class="notice" role="status">${escape(message)}</p>${s.verified ? `<div class="account"><h2>أهلاً بالمستخدم التجريبي</h2><p>رصيد تجريبي: <b>0.00 USDT</b></p><p>الإيداع والسحب والتحويل والتداول غير متاحين. هذه ليست جلسة حساب حقيقي.</p></div>` : form('issue','<button type="submit">إظهار رمز تجريبي</button>')}${s.code && !s.verified ? `<p>رمزك الوهمي:</p><div class="code">${escape(s.code)}</div><small>صالح لمدة دقيقة من إصداره، بحد أقصى 3 محاولات. استخدم آخر رمز تم إصداره.</small>${form('verify','<label for="entered">اكتب الرمز الظاهر</label><input id="entered" name="code" type="text" inputmode="numeric" autocomplete="off" pattern="[0-9]{6}" minlength="6" maxlength="6" required><button type="submit">تجربة الدخول</button>')}` : ''}${form('reset','<button type="submit">إنهاء / إعادة ضبط التجربة</button>')}<small>الحالة مؤقتة وتختفي بعد 30 دقيقة أو عند إعادة تشغيل الخادم. لا يتم تعديل بيانات حسابك الحقيقي.</small><p><a href="/index.html">العودة للرئيسية</a></p></section></main></body></html>`;
}
router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const cookies = String(req.headers.cookie || '').split(';').map(c => c.trim());
  const entry = cookies.find(c => c.startsWith('apex_otp_demo='));
  req.demo = store.get(entry ? entry.slice('apex_otp_demo='.length) : '');
  res.cookie('apex_otp_demo', req.demo.id, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/demo-otp', maxAge: 30 * 60 * 1000 });
  next();
});
router.get('/', (req, res) => res.type('html').send(renderDemo(req.demo)));
router.post('/:action', (req, res) => {
  if (!req.body || req.body.csrf !== req.demo.csrf) return res.status(403).type('html').send(renderDemo(req.demo, 'انتهت صلاحية الصفحة؛ أعد فتح الصفحة وحاول مجدداً.'));
  const a = req.params.action;
  if (!['issue', 'verify', 'reset'].includes(a)) return res.sendStatus(404);
  const message = a === 'issue' ? store.issue(req.demo) : a === 'verify' ? store.verify(req.demo, req.body.code) : store.reset(req.demo);
  res.type('html').send(renderDemo(req.demo, message));
});
export default router;
