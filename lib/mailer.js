// ===== نظام إرسال البريد — يدعم API عبر HTTPS و SMTP =====
//
// لماذا التغيير؟
// 1) Render (الخطة المجانية) يحجب المنافذ 25/465/587 منذ 26 أيلول/سبتمبر 2025،
//    فـ Gmail SMTP يفشل بلا أي رسالة واضحة → كل مسارات الرمز ترجّع 503.
//    الحل: إرسال عبر HTTPS API (Resend / Brevo / SendGrid) وهو مسموح دائماً.
// 2) الأسرار لا تُطبع في السجلات أبداً (كان يظهر جزء من الرسائل/المزوّد).
// 3) مهلة قصوى + محاولة واحدة، فلا تتعلّق الطلبات عند تعطّل المزوّد.
//
// التهيئة (متغيرات بيئة على Render فقط — لا ملفات ولا Git):
//   الخيار A (موصى به): RESEND_API_KEY + MAIL_FROM_EMAIL
//                       أو BREVO_API_KEY + MAIL_FROM_EMAIL
//                       أو SENDGRID_API_KEY + MAIL_FROM_EMAIL
//   الخيار B (SMTP):    SMTP_HOST + SMTP_PORT + SMTP_USER + SMTP_PASS  (أو EMAIL_USER/EMAIL_PASS)
//                       يحتاج خطة مدفوعة على Render؛ المنفذ 25 محجوب دائماً.
// الدوال المُصدَّرة هي نفسها التي يستوردها server.js بلا أي تعديل هناك.
import nodemailer from 'nodemailer';

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function mailAddress(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value) ? value : '';
}

// سجلّ بسيط في الذاكرة لمراقبة نجاح/فشل الإرسال
const _log = [];
function _push(entry) {
  _log.push({ at: Date.now(), ...entry });
  if (_log.length > 500) _log.splice(0, _log.length - 500);
}
function _mask(to) {
  const s = String(to || '');
  const at = s.indexOf('@');
  if (at <= 0) return s ? s[0] + '***' : '';
  const name = s.slice(0, at);
  return (name.length <= 2 ? name[0] : name.slice(0, 2)) + '***' + s.slice(at);
}

let _transport = null;   // SMTP
let _ready = false;
let _provider = 'none';  // resend | brevo | sendgrid | smtp | none

const HTTP_TIMEOUT = 12000;

function env(k) { return String(process.env[k] || '').trim(); }

// اختيار المزوّد: HTTPS أولاً (يعمل على الاستضافة المجانية)، ثم SMTP
function pickProvider() {
  const forced = env('MAIL_PROVIDER').toLowerCase();
  if (forced === 'smtp') return 'smtp';
  if (forced === 'resend' || forced === 'brevo' || forced === 'sendgrid') return forced;
  if (env('RESEND_API_KEY')) return 'resend';
  if (env('BREVO_API_KEY')) return 'brevo';
  if (env('SENDGRID_API_KEY')) return 'sendgrid';
  if ((env('SMTP_HOST') && env('SMTP_USER') && env('SMTP_PASS')) || (env('EMAIL_USER') && env('EMAIL_PASS'))) return 'smtp';
  return 'none';
}

export function isMailerConfigured() {
  const p = pickProvider();
  if (!fromAddress()) return false;
  if (p === 'resend') return !!env('RESEND_API_KEY');
  if (p === 'brevo') return !!env('BREVO_API_KEY');
  if (p === 'sendgrid') return !!env('SENDGRID_API_KEY');
  if (p === 'smtp') return !!(env('SMTP_USER') || env('EMAIL_USER')) && !!(env('SMTP_PASS') || env('EMAIL_PASS'));
  return false;
}

export function mailerProvider() {
  return pickProvider();
}

// عنوان المُرسِل: يجب أن يكون نطاقاً موثّقاً عند مزوّدي API (SPF/DKIM)
function fromAddress() {
  const e = mailAddress(env('MAIL_FROM_EMAIL') || env('EMAIL_USER') || env('SMTP_USER'));
  if (!e) return null;
  return { email: e, name: env('MAIL_FROM_NAME') || 'Apex Crypto' };
}

export async function initMailer() {
  _provider = pickProvider();
  if (!isMailerConfigured()) {
    console.warn('[mailer] لا يوجد إعداد بريد: اضبط RESEND_API_KEY أو BREVO_API_KEY أو SENDGRID_API_KEY أو SMTP_*. ');
    return false;
  }
  if (_provider !== 'smtp') {
    _ready = true;
    console.log('[mailer] مزوّد البريد: ' + _provider + ' (HTTPS API). المُرسِل: ' + (_mask((fromAddress() || {}).email) || 'غير مضبوط'));
    if (!fromAddress()) console.warn('[mailer] MAIL_FROM_EMAIL غير مضبوط — الإرسال سيفشل حتى يضبط عنوان مُرسِل موثّق.');
    return true;
  }
  // ---- SMTP ----
  const host = env('SMTP_HOST') || 'smtp.gmail.com';
  const port = Number(env('SMTP_PORT') || 587);
  const user = env('SMTP_USER') || env('EMAIL_USER');
  const pass = (env('SMTP_PASS') || env('EMAIL_PASS')).replace(/\s+/g, ''); // كلمة تطبيق Gmail بلا مسافات
  _transport = nodemailer.createTransport({
    host,
    port: isFinite(port) ? port : 587,
    secure: port === 465,
    requireTLS: port !== 465,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
    disableFileAccess: true, disableUrlAccess: true,
    auth: { user, pass },
  });
  try {
    await _transport.verify();
    _ready = true;
    console.log('[mailer] تم التحقق من SMTP (' + host + ':' + port + ') بنجاح.');
    return true;
  } catch (err) {
    _ready = false;
    // لا نطبع أي تفاصيل اعتماد — فقط السبب
    console.error('[mailer] فشل التحقق من SMTP:', err.code || err.message);
    console.error('[mailer] تذكير: خطط Render المجانية تحجب المنافذ 25/465/587 — استخدم مزوّد API عبر HTTPS.');
    return false;
  }
}

async function _sendHttp(provider, from, to, subject, text, html) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT);
  try {
    let url, headers, body;
    if (provider === 'resend') {
      url = 'https://api.resend.com/emails';
      headers = { 'Authorization': 'Bearer ' + env('RESEND_API_KEY'), 'Content-Type': 'application/json' };
      body = { from: from.name + ' <' + from.email + '>', to: [to], subject, html, text };
    } else if (provider === 'brevo') {
      url = 'https://api.brevo.com/v3/smtp/email';
      headers = { 'api-key': env('BREVO_API_KEY'), 'Content-Type': 'application/json', 'Accept': 'application/json' };
      body = { sender: { email: from.email, name: from.name }, to: [{ email: to }], subject, htmlContent: html, textContent: text };
    } else {
      url = 'https://api.sendgrid.com/v3/mail/send';
      headers = { 'Authorization': 'Bearer ' + env('SENDGRID_API_KEY'), 'Content-Type': 'application/json' };
      body = {
        personalizations: [{ to: [{ email: to }] }],
        from: { email: from.email, name: from.name },
        subject,
        content: [{ type: 'text/plain', value: text }, { type: 'text/html', value: html }],
      };
    }
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
    if (res.ok) return { ok: true };
    return { ok: false, error: 'http_' + res.status };
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : (e.code || e.message) };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendMail({ to, subject, text, html, kind } = {}) {
  to = mailAddress(to);
  if (!to || typeof subject !== 'string' || /[\r\n]/.test(subject) || subject.length > 200) return false;
  const provider = pickProvider();
  if (provider === 'none') {
    _push({ ok: false, kind: kind || '', to: _mask(to), subject, error: 'no_config' });
    console.error('[mailer] لا يوجد إعداد بريد — لن تُرسل الرسائل.');
    return false;
  }
  const from = fromAddress();
  if (!from) {
    _push({ ok: false, kind: kind || '', to: _mask(to), subject, error: 'no_from' });
    console.error('[mailer] MAIL_FROM_EMAIL غير مضبوط/غير صالح.');
    return false;
  }
  text = String(text == null ? '' : text);
  html = html || '<p>' + escapeHtml(text) + '</p>';

  let result = { ok: false, error: 'not_sent' };
  for (let attempt = 0; attempt < 1 && !result.ok; attempt++) {
    if (provider === 'smtp') {
      if (!_transport) { try { await initMailer(); } catch (e) {} }
      if (!_transport) { result = { ok: false, error: 'no_transport' }; break; }
      try {
        await _transport.sendMail({
          from: '"' + from.name + '" <' + from.email + '>',
          to, subject, text, html,
          disableFileAccess: true, disableUrlAccess: true,
        });
        result = { ok: true };
      } catch (err) {
        result = { ok: false, error: err.code || err.message };
        if (err.code === 'EAUTH') break; // اعتماد خاطئ: لا فائدة من التكرار
      }
    } else {
      result = await _sendHttp(provider, from, to, subject, text, html);
      if (result.ok || /http_4\d\d/.test(result.error || '')) break;
    }
  }

  if (result.ok) {
    _push({ ok: true, kind: kind || '', to: _mask(to), subject, provider });
    console.log('[mailer] أُرسل (' + kind + ') إلى ' + _mask(to) + ' عبر ' + provider);
    return true;
  }
  _push({ ok: false, kind: kind || '', to: _mask(to), subject, provider, error: result.error });
  console.error('[mailer] فشل الإرسال إلى ' + _mask(to) + ' عبر ' + provider + ': ' + result.error);
  return false;
}

// Supports server object calls and legacy (to, code) calls.
export async function sendOtp(input, otp) {
  const d = input && typeof input === 'object' ? input : { to: input, code: otp };
  const code = String(d.code == null ? '' : d.code);
  if (!/^\d{6}$/.test(code)) return false;
  const purpose = d.purpose === 'login' ? 'الدخول' : (d.amount != null ? 'السحب' : 'التحقق');
  const validity = d.purpose === 'login' ? '59 ثانية' : 'مدة قصيرة وفق شاشة التحقق';
  return sendMail({
    to: d.to, kind: 'otp', subject: 'رمز تأكيد ' + purpose + ' - Apex Crypto',
    text: 'رمز التحقق الخاص بك هو: ' + code + '. صالح ' + validity + '. لا تشاركه مع أحد، وفريق الدعم لا يطلبه أبداً.',
    html: '<div style="font-family:Tahoma,Arial,sans-serif"><h3>رمز التحقق: <b style="font-size:26px;letter-spacing:6px">' + escapeHtml(code) + '</b></h3>' +
      '<p style="color:#555">صالح ' + validity + '. لا تشاركه مع أحد — فريق Apex لا يطلب هذا الرمز إطلاقاً.</p></div>',
  });
}

export async function sendEmailChangeOtp(input, otp) {
  const d = input && typeof input === 'object' ? input : { to: input, code: otp };
  const code = String(d.code == null ? '' : d.code);
  if (!/^\d{6}$/.test(code)) return false;
  return sendMail({
    to: d.to, kind: 'email_change_otp', subject: 'رمز تغيير البريد - Apex Crypto',
    text: 'رمز تأكيد تغيير البريد: ' + code + '. صالح 5 دقائق.',
    html: '<h3>رمز تأكيد تغيير البريد: <b>' + escapeHtml(code) + '</b></h3>',
  });
}

export async function sendTransferAlert(input, details) {
  const d = input && typeof input === 'object' ? input : { to: input, details };
  const body = d.details != null ? String(d.details) :
    'نوع العملية: ' + String(d.kind || 'transfer') + '، المبلغ: ' + String(d.amount || '') +
    ' ' + String(d.currency || '') + '، الطرف: ' + String(d.counterparty || '') +
    '، الوصول الداخلي: ' + (d.delivered ? 'نعم' : 'لا');
  return sendMail({
    to: d.to, kind: 'transfer', subject: 'إشعار تحويل - Apex Crypto',
    text: body, html: '<h3>تفاصيل التحويل:</h3><p>' + escapeHtml(body) + '</p>',
  });
}

export function getMailLog({ limit = 200 } = {}) {
  return _log.slice().reverse().slice(0, Math.max(1, Math.min(500, Number(limit) || 200)));
}

export function getMailStats() {
  const dayAgo = Date.now() - 86400000;
  let sent = 0, failed = 0, last24hFailed = 0, lastError = '';
  for (const e of _log) {
    if (e.ok) sent++; else { failed++; if (e.at >= dayAgo) last24hFailed++; if (!lastError) lastError = e.error || 'unknown'; }
  }
  return { total: _log.length, sent, failed, last24hFailed, lastError, provider: pickProvider(), configured: isMailerConfigured() };
}
