/* Apex Service Worker — إشعارات النظام للتنبيهات السعرية */
/* ملاحظة أمنية: الرسائل تصل من صفحات نفس الأصل فقط، لكن قيم الإشعار
   (العنوان/النص/الرابط/الأيقونة) تُعامَل كمدخل غير موثوق: الرابط يُقيَّد
   بنفس الأصل وبمسار نسبي، والأيقونة كذلك، حتى لا يتحوّل الإشعار إلى
   تحويل لمحتوى خارجي أو رابط javascript:. */
self.addEventListener('install', function (e) { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

var DEFAULT_URL = 'alerts.html';
var MAX_TITLE = 120;
var MAX_BODY = 300;

function clip(v, n) {
  var s = (v == null ? '' : String(v));
  return s.length > n ? s.slice(0, n) : s;
}

// رابط داخلي فقط: نفس الأصل + http/https + مسار يبدأ بـ / أو ملف نسبي
function safeUrl(u) {
  try {
    var s = String(u || '').trim();
    if (!s) return DEFAULT_URL;
    var abs = new URL(s, self.location.origin);
    if (abs.origin !== self.location.origin) return DEFAULT_URL;
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return DEFAULT_URL;
    var out = abs.pathname + abs.search + abs.hash;
    // منع //evil.com والمسارات الفارغة
    if (!out || out.indexOf('//') === 0) return DEFAULT_URL;
    return out.charAt(0) === '/' ? out : DEFAULT_URL;
  } catch (e) { return DEFAULT_URL; }
}

function safeIcon(u) {
  try {
    var s = String(u || '').trim();
    if (!s) return undefined;
    var abs = new URL(s, self.location.origin);
    if (abs.origin !== self.location.origin) return undefined;
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return undefined;
    return abs.href;
  } catch (e) { return undefined; }
}

self.addEventListener('message', function (e) {
  var d = (e.data && typeof e.data === 'object') ? e.data : {};
  if (d.type !== 'notify') return;
  var icon = safeIcon(d.icon);
  var opts = {
    body: clip(d.body, MAX_BODY),
    tag: clip(d.tag, 40) || undefined,
    renotify: true,
    requireInteraction: true,
    vibrate: [200, 100, 200, 100, 200],
    data: { url: safeUrl(d.url) }
  };
  if (icon) { opts.icon = icon; opts.badge = icon; }
  self.registration.showNotification(clip(d.title, MAX_TITLE) || 'Apex', opts);
});

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = safeUrl(e.notification.data && e.notification.data.url);
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    for (var i = 0; i < cs.length; i++) {
      if ('focus' in cs[i]) {
        cs[i].focus();
        try { cs[i].navigate(url); } catch (_) {}
        return;
      }
    }
    if (clients.openWindow) return clients.openWindow(url);
  }));
});

// مزامنة دورية في الخلفية (تعمل فقط عند تثبيت التطبيق كـ PWA ومنح الإذن)
self.addEventListener('periodicsync', function (e) {
  if (e.tag === 'apex-price-alerts') { e.waitUntil(bgCheck()); }
});
async function bgCheck() {
  // لا يمكن قراءة localStorage من الـ SW؛ الفحص الفعلي يتم من الصفحة طالما أي تبويب مفتوح.
  return;
}
