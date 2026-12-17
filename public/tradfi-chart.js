/* tradfi-chart.js — رسم شموع احترافي (Canvas 2D) بدون أي مكتبات خارجية.
   مصمَّم لمستوى منصّات التداول العالمية:
   • دقّة Retina (devicePixelRatio) وخطوط 1px حادّة بلا ضباب.
   • مقياس سعري بأرقام «مستديرة» + شبكة أفقية هادئة.
   • محور زمني ذكي يتكيّف مع الفاصل (دقائق/ساعات/أيام).
   • تقاطع (crosshair) بخطّين متقطّعين + وسم سعر ووسم وقت.
   • بطاقة OHLC عائمة بمؤشّر التغيّر والحجم.
   • خط سعر آخر شمعة + وسمه الملوّن.
   • متوسطات متحركة MA7 / MA25.
   • تكبير بعجلة الفأرة حول المؤشّر، سحب للتمرير، قرص باللمس، نقر مزدوج لإعادة الضبط.
   • تحديث حيّ للشمعة الجارية بلا إعادة رسم كامل للصفحة. */
(function (global) {
  'use strict';
  if (global.TradFiChart) return;

  const C = {
    bg: 'transparent',
    grid: 'rgba(255,255,255,.045)',
    gridStrong: 'rgba(255,255,255,.075)',
    axis: '#5c6675',
    axisText: '#7d8899',
    up: '#0ecb81',
    down: '#f6465d',
    gold: '#f0b90b',
    ma7: '#f0b90b',
    ma25: '#7b61ff',
    cross: 'rgba(224,231,240,.45)',
    tagBg: '#1b222c',
    tagText: '#e6ebf2',
  };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function niceStep(range, count) {
    if (!(range > 0)) return 1;
    const raw = range / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1;
    return step * mag;
  }
  const two = (n) => (n < 10 ? '0' : '') + n;

  class TradFiChart {
    constructor(canvas, opts) {
      this.cv = canvas;
      this.ctx = canvas.getContext('2d');
      this.opt = opts || {};
      this.data = [];
      this.ticker = '';
      this.interval = '1h';
      this.precision = 2;
      this.bars = 110;
      this.offset = 0;       // أول شمعة ظاهرة (بالفهرس المطلق)
      this.hover = null;     // {x,y,i}
      this.drag = null;
      this._raf = 0;
      this._dpr = 1;
      this.maOn = true;
      this._needMoreCooldown = 0;
      this._pinch = null;
      this._destroyed = false;
      this._bind();
      this._observe();
      this.resize();
    }

    /* ---------- lifecycle ---------- */
    _bind() {
      const cv = this.cv;
      this._onDown = (e) => {
        if (!this.data.length) return;
        if (e.pointerType === 'touch' && this._pinch) return;
        cv.setPointerCapture && cv.setPointerCapture(e.pointerId);
        this.drag = { x: e.clientX, offset: this.offset, moved: false };
        cv.style.cursor = 'grabbing';
      };
      this._onMove = (e) => {
        if (!this.data.length) return;
        const r = cv.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        if (this.drag) {
          const cw = this.plotW() / this.bars;
          const delta = Math.round((this.drag.x - e.clientX) / cw);
          if (Math.abs(e.clientX - this.drag.x) > 2) this.drag.moved = true;
          this._setOffset(this.drag.offset + delta);
        }
        const i = this.indexAt(x);
        this.hover = i == null ? null : { x, y, i };
        this._cursor(x);
        this.draw();
        if (typeof this.opt.onHover === 'function') this.opt.onHover(i == null ? null : this.data[i], x, y);
      };
      this._onUp = () => { this.drag = null; cv.style.cursor = 'crosshair'; };
      this._onLeave = () => { this.hover = null; this.drag = null; cv.style.cursor = 'crosshair'; this.draw(); if (typeof this.opt.onHover === 'function') this.opt.onHover(null); };
      this._onWheel = (e) => {
        if (!this.data.length) return;
        e.preventDefault();
        const r = cv.getBoundingClientRect();
        const x = e.clientX - r.left;
        const plotW = this.plotW();
        if (x < 0 || x > plotW) return;
        const ratio = x / Math.max(1, plotW);
        const anchor = this.offset + ratio * this.bars;
        const factor = e.deltaY > 0 ? 1.18 : 0.85;
        const next = clamp(Math.round(this.bars * factor), 24, 420);
        if (next === this.bars) return;
        this.bars = next;
        this._setOffset(Math.round(anchor - ratio * this.bars));
        this.draw();
      };
      this._onDbl = () => { this.bars = 110; this._follow(); this.draw(); };
      this._onTouchStart = (e) => {
        if (e.touches.length !== 2) return;
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        this._pinch = { d, bars: this.bars };
        this.drag = null;
      };
      this._onTouchMove = (e) => {
        if (!this._pinch || e.touches.length !== 2) return;
        e.preventDefault();
        const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
        const next = clamp(Math.round(this._pinch.bars * (this._pinch.d / Math.max(1, d))), 24, 420);
        if (next !== this.bars) { this.bars = next; this._follow(); this.draw(); }
      };
      this._onTouchEnd = () => { this._pinch = null; };

      cv.addEventListener('pointerdown', this._onDown);
      cv.addEventListener('pointermove', this._onMove);
      cv.addEventListener('pointerup', this._onUp);
      cv.addEventListener('pointercancel', this._onUp);
      cv.addEventListener('pointerleave', this._onLeave);
      cv.addEventListener('wheel', this._onWheel, { passive: false });
      cv.addEventListener('dblclick', this._onDbl);
      cv.addEventListener('touchstart', this._onTouchStart, { passive: true });
      cv.addEventListener('touchmove', this._onTouchMove, { passive: false });
      cv.addEventListener('touchend', this._onTouchEnd);
      cv.style.cursor = 'crosshair';
      cv.style.touchAction = 'pan-y';
    }

    _observe() {
      if (typeof ResizeObserver === 'function') {
        this._ro = new ResizeObserver(() => { this.resize(); });
        this._ro.observe(this.cv.parentElement || this.cv);
      } else {
        this._onRz = () => this.resize();
        global.addEventListener('resize', this._onRz);
      }
    }

    destroy() {
      this._destroyed = true;
      clearTimeout(this._raf);
      if (this._ro) this._ro.disconnect();
      else if (this._onRz) global.removeEventListener('resize', this._onRz);
      const cv = this.cv;
      cv.removeEventListener('pointerdown', this._onDown);
      cv.removeEventListener('pointermove', this._onMove);
      cv.removeEventListener('pointerup', this._onUp);
      cv.removeEventListener('pointercancel', this._onUp);
      cv.removeEventListener('pointerleave', this._onLeave);
      cv.removeEventListener('wheel', this._onWheel);
      cv.removeEventListener('dblclick', this._onDbl);
      cv.removeEventListener('touchstart', this._onTouchStart);
      cv.removeEventListener('touchmove', this._onTouchMove);
      cv.removeEventListener('touchend', this._onTouchEnd);
    }

    /* ---------- geometry ---------- */
    plotW() { return Math.max(10, (this.W || 300) - this.padR); }
    get padR() { return 62; }
    get padT() { return 8; }
    get padB() { return 22; }
    volH() { const h = (this.H || 200) - this.padT - this.padB; return Math.max(18, Math.min(52, h * 0.16)); }

    resize() {
      const cv = this.cv;
      const parent = cv.parentElement || cv;
      const w = Math.max(120, Math.round(cv.clientWidth || parent.clientWidth || 300));
      const h = Math.max(160, Math.round(cv.clientHeight || 260));
      const dpr = Math.min(3, global.devicePixelRatio || 1);
      this.W = w; this.H = h; this._dpr = dpr;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.draw();
    }

    _setOffset(v) {
      const max = Math.max(0, this.data.length - this.bars);
      const next = clamp(v, 0, max);
      if (next !== this.offset) this.offset = next;
      if (this.offset < 26 && typeof this.opt.onNeedMore === 'function' && Date.now() > this._needMoreCooldown) {
        this._needMoreCooldown = Date.now() + 1200;
        this.opt.onNeedMore();
      }
    }
    _follow() { this.offset = Math.max(0, this.data.length - this.bars); }
    _atRight() { return this.offset >= Math.max(0, this.data.length - this.bars) - 1; }
    _cursor(x) {
      const plotW = this.plotW();
      this.cv.style.cursor = x > plotW ? 'default' : this.drag ? 'grabbing' : 'crosshair';
    }
    indexAt(x) {
      const plotW = this.plotW();
      if (x < 0 || x > plotW || !this.data.length) return null;
      const cw = plotW / this.bars;
      const i = this.offset + Math.floor(x / cw);
      if (i < 0 || i >= this.data.length) return null;
      return i;
    }

    /* ---------- data ---------- */
    setData(list, meta) {
      meta = meta || {};
      const stick = this._atRight();
      this.data = Array.isArray(list) ? list : [];
      if (meta.ticker) this.ticker = meta.ticker;
      if (meta.interval) this.interval = meta.interval;
      if (meta.precision != null) this.precision = meta.precision;
      this.bars = clamp(this.bars, 24, Math.max(24, this.data.length));
      if (stick) this._follow(); else this._setOffset(this.offset);
      this.resize();
    }

    /** تحديث الشمعة الجارية (أو إضافة شمعة جديدة عند إغلاق الفاصل). */
    setLive(candle) {
      if (!candle || !this.data.length) return;
      const last = this.data[this.data.length - 1];
      if (candle.time === last.time) {
        this.data[this.data.length - 1] = candle;
      } else if (candle.time > last.time) {
        const stick = this._atRight();
        this.data.push(candle);
        if (this.data.length > 4600) this.data.splice(0, this.data.length - 4600);
        if (stick) this._follow();
      }
      this.draw();
    }

    /* ---------- drawing ---------- */
    draw() {
      if (this._destroyed) return;
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this._paint(); });
    }

    _paint() {
      const ctx = this.ctx;
      const W = this.W, H = this.H;
      if (!W || !H) return;
      ctx.clearRect(0, 0, W, H);
      ctx.direction = 'ltr';

      const plotW = this.plotW();
      const padT = this.padT, padB = this.padB;
      const volH = this.volH();
      const gap = 10;
      const priceH = H - padT - padB - volH - gap;
      const volTop = padT + priceH + gap;

      const view = this.data.slice(this.offset, this.offset + this.bars);
      if (!view.length) {
        ctx.fillStyle = C.axisText;
        ctx.font = '12px Tahoma, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('لا توجد بيانات', W / 2, H / 2);
        return;
      }

      // ---- مقياس السعر ----
      let hi = -Infinity, lo = Infinity, vmax = 0;
      for (const c of view) { if (c.high > hi) hi = c.high; if (c.low < lo) lo = c.low; const v = c.volume || 0; if (v > vmax) vmax = v; }
      const ma7 = this._ma(view, 7), ma25 = this._ma(view, 25);
      for (const v of [ma7, ma25]) for (const p of v) if (p != null) { if (p > hi) hi = p; if (p < lo) lo = p; }
      if (!(hi > lo)) { hi = lo + Math.max(1e-6, Math.abs(lo) * 1e-4); }
      const pad = (hi - lo) * 0.10;
      hi += pad; lo -= pad;
      const yOf = (p) => padT + ((hi - p) / (hi - lo)) * priceH;
      const cw = plotW / view.length;

      // ---- مقياس الحجم ----
      vmax = vmax || 1;

      // ---- شبكة أفقية + محور السعر ----
      const ticks = Math.max(5, Math.round(priceH / 34));
      const step = niceStep(hi - lo, ticks);
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textBaseline = 'middle';
      for (let p = Math.ceil(lo / step) * step; p <= hi + step * 1e-6; p += step) {
        const y = Math.round(yOf(p)) + 0.5;
        if (y < padT - 1 || y > padT + priceH + 1) continue;
        ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
        ctx.fillStyle = C.axisText; ctx.textAlign = 'left';
        ctx.fillText(this._fmt(p, true), plotW + 8, y);
      }

      // ---- شبكة رأسية + محور الزمن ----
      const tStep = Math.max(1, Math.round(view.length / 6));
      ctx.textBaseline = 'top';
      for (let i = 0; i < view.length; i += tStep) {
        const x = Math.round(i * cw + cw / 2) + 0.5;
        ctx.strokeStyle = C.grid;
        ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + priceH + gap + volH); ctx.stroke();
        ctx.fillStyle = C.axisText;
        ctx.textAlign = i === 0 ? 'left' : 'center';
        if (i === 0) { ctx.textAlign = 'left'; }
        const lbl = this._time(view[i].time);
        const tx = clamp(x, 2, plotW - 2);
        ctx.fillText(lbl, tx, H - padB + 5);
      }

      // ---- خطوط المتوسطات ----
      if (this.maOn) {
        this._line(ctx, ma25, cw, yOf, C.ma25, 1.1);
        this._line(ctx, ma7, cw, yOf, C.ma7, 1.1);
      }

      // ---- الشموع + الحجم ----
      const bw = Math.max(1, Math.min(14, cw * 0.66));
      for (let i = 0; i < view.length; i++) {
        const c = view[i];
        const bull = c.close >= c.open;
        const col = bull ? C.up : C.down;
        const x = i * cw + cw / 2;
        const xr = Math.round(x) + 0.5;
        // الفتيل
        ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xr, yOf(c.high)); ctx.lineTo(xr, yOf(c.low)); ctx.stroke();
        // الجسم
        const yO = yOf(c.open), yC = yOf(c.close);
        const top = Math.min(yO, yC);
        const hgt = Math.max(1, Math.abs(yC - yO));
        ctx.fillStyle = col;
        if (bw <= 2.2) {
          ctx.fillRect(xr - 0.5, top, 1, hgt);
        } else {
          ctx.fillRect(Math.round(x - bw / 2), Math.round(top), Math.round(bw), Math.round(hgt));
        }
        // الحجم
        const vh = Math.max(1, ((c.volume || 0) / vmax) * volH);
        ctx.globalAlpha = 0.34;
        ctx.fillStyle = col;
        ctx.fillRect(Math.round(x - bw / 2), Math.round(volTop + volH - vh), Math.max(1, Math.round(bw)), Math.round(vh));
        ctx.globalAlpha = 1;
      }

      // ---- خط السعر الأخير + وسمه ----
      const last = view[view.length - 1];
      const ly = Math.round(yOf(last.close)) + 0.5;
      const lastUp = last.close >= last.open;
      ctx.save();
      ctx.strokeStyle = lastUp ? 'rgba(14,203,129,.55)' : 'rgba(246,70,93,.55)';
      ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(plotW, ly); ctx.stroke();
      ctx.restore();
      this._tag(ctx, plotW + 1, ly, this._fmt(last.close, true), lastUp ? C.up : C.down, true);

      // ---- علامة الفتح في بداية الجلسة (اختياري) ----
      // ---- التقاطع ----
      if (this.hover && this.hover.i >= this.offset && this.hover.i < this.offset + view.length) {
        const hx = Math.round((this.hover.i - this.offset) * cw + cw / 2) + 0.5;
        const hy = clamp(this.hover.y, padT, volTop + volH);
        ctx.save();
        ctx.strokeStyle = C.cross; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, volTop + volH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, Math.round(hy) + 0.5); ctx.lineTo(plotW, Math.round(hy) + 0.5); ctx.stroke();
        ctx.restore();
        const pv = hi - ((hy - padT) / priceH) * (hi - lo);
        this._tag(ctx, plotW + 1, Math.round(hy) + 0.5, this._fmt(pv, true), C.tagBg, false);
        // وسم الوقت
        const lbl = this._time(view[this.hover.i - this.offset].time, true);
        ctx.font = '10px Tahoma, sans-serif';
        const tw = ctx.measureText(lbl).width + 12;
        const tx = clamp(hx - tw / 2, 0, plotW - tw);
        ctx.fillStyle = C.tagBg;
        this._roundRect(ctx, tx, H - padB + 2, tw, 16, 3); ctx.fill();
        ctx.fillStyle = C.tagText; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(lbl, tx + tw / 2, H - padB + 10);
      }

      // ---- بطاقة OHLC ----
      this._legend(ctx, view, plotW, padT);
      // ---- علامة مائية ----
      if (this.ticker) {
        ctx.save();
        ctx.globalAlpha = 0.045;
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold ' + Math.round(Math.min(64, plotW / 6)) + 'px Tahoma, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(this.ticker, plotW / 2, padT + priceH / 2);
        ctx.restore();
      }
    }

    _ma(view, n) {
      const out = [];
      let sum = 0;
      for (let i = 0; i < view.length; i++) {
        sum += view[i].close;
        if (i >= n) sum -= view[i - n].close;
        out.push(i >= n - 1 ? sum / n : null);
      }
      return out;
    }

    _line(ctx, arr, cw, yOf, color, width) {
      let started = false;
      ctx.save();
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = 0.85;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v == null) { started = false; continue; }
        const x = i * cw + cw / 2, y = yOf(v);
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    _tag(ctx, x, y, text, bg, light) {
      ctx.save();
      ctx.font = 'bold 10px Tahoma, sans-serif';
      const tw = ctx.measureText(text).width + 10;
      const h = 16;
      ctx.fillStyle = bg;
      this._roundRect(ctx, x, y - h / 2, tw, h, 3); ctx.fill();
      ctx.fillStyle = light ? '#05070a' : C.tagText;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, x + tw / 2, y + 0.5);
      ctx.restore();
    }

    _legend(ctx, view, plotW, padT) {
      const i = this.hover && this.hover.i >= this.offset && this.hover.i < this.offset + view.length ? this.hover.i - this.offset : view.length - 1;
      const c = view[i]; if (!c) return;
      const prev = view[i - 1] ? view[i - 1].close : c.open;
      const chg = prev ? ((c.close - prev) / prev) * 100 : 0;
      const up = c.close >= c.open;
      const col = up ? C.up : C.down;
      ctx.save();
      ctx.direction = 'ltr';
      ctx.font = '10px Tahoma, sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      let x = 8;
      const y = padT + 6;
      const pair = (label, value, color) => {
        ctx.fillStyle = C.axis;
        ctx.fillText(label, x, y);
        x += ctx.measureText(label).width + 4;
        ctx.fillStyle = color;
        ctx.fillText(value, x, y);
        x += ctx.measureText(value).width + 11;
      };
      pair('O', this._fmt(c.open, true), C.tagText);
      pair('H', this._fmt(c.high, true), C.tagText);
      pair('L', this._fmt(c.low, true), C.tagText);
      pair('C', this._fmt(c.close, true), col);
      const chgTxt = (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%';
      ctx.fillStyle = chg > 0 ? C.up : chg < 0 ? C.down : C.axis;
      ctx.fillText(chgTxt, x, y);
      x += ctx.measureText(chgTxt).width + 12;
      ctx.fillStyle = C.axis;
      const volTxt = 'Vol ' + this._compact(c.volume);
      if (x + ctx.measureText(volTxt).width < plotW - 74) ctx.fillText(volTxt, x, y);
      ctx.restore();
    }

    _roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }

    /* ---------- formatting ---------- */
    _fmt(v, axis) {
      const n = Number(v);
      if (!Number.isFinite(n)) return '—';
      const p = this.precision;
      return n.toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p });
    }
    _compact(v) {
      const n = Number(v) || 0;
      if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
      if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
      return n.toFixed(0);
    }
    _time(ts, withDate) {
      const d = new Date(Number(ts) || 0);
      const iv = this.interval;
      const hm = two(d.getHours()) + ':' + two(d.getMinutes());
      const dm = two(d.getDate()) + '/' + two(d.getMonth() + 1);
      if (iv === '1d') return dm;
      if (iv === '1h' || iv === '4h') return withDate ? dm + ' ' + hm : hm;
      return hm;
    }
  }

  global.TradFiChart = TradFiChart;
})(window);
