// =====================================================================
//  時系列の折れ線グラフ（canvas・ライブラリ非依存）
//
//  ・y軸は必ず1本だけ。単位の違うもの（価格・出品者数・ランキング）は
//    同じ絵に重ねず、グラフを分けて縦に並べる。
//  ・色はCSSカスタムプロパティから読むので、ダークモードは勝手に付いてくる。
//    線の色も 'var(--c-cart)' の形で渡せば、描くたびにその時の色に直す
//    （画面の色を切り替えたら draw() し直すだけでよい）。
// =====================================================================

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
const DAY_MS = 86400000;

function cssVar(style, name, fallback) {
  const v = style.getPropertyValue(name).trim();
  return v || fallback;
}

// 'var(--c-cart)' → その時の色。それ以外（#2a78d6 など）はそのまま
function resolveColor(style, color) {
  const m = /^var\((--[\w-]+)\)$/.exec(color || '');
  return m ? cssVar(style, m[1], '#888888') : color;
}

export class TimeChart {
  /**
   * canvas : 描画先
   * opts.format : (v) => 表示文字列
   * opts.invertY: 小さいほど良い指標（ランキング）で上下を反転する
   */
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opts = Object.assign({ format: (v) => String(v), invertY: false, minHeight: 150 }, opts);
    // 高さは最初に決めて固定する。CSSの height:auto のままだと、非表示の間に描いた
    // 幅1pxの絵の縦横比で、表示した瞬間に何万pxもの縦長になる（買取グラフで起きていた）
    this.height = Math.max(this.opts.minHeight, Number(canvas.getAttribute('height')) || 0);
    canvas.style.height = this.height + 'px';
    this.series = [];
    this.domain = null;
    this.hover = null;
    this.tooltip = null;
    this.frame = 0;   // 次の描画を予約している requestAnimationFrame の番号
    this._bind();
  }

  /**
   * series : [{key, label, color, points:[{t,v}], dashed, hold}]
   *   hold: false … 毎日の記録のように、最後の点より後の値が分からないもの。線を右端まで伸ばさない
   * domain : {from, to} 横軸の範囲。Keepaの履歴は値が変わったときにしか点が無いので、
   *   点の範囲に合わせると右端が「最後に変わった日」になり、並べたグラフの横軸もずれる
   */
  setSeries(series, domain = null) {
    this.series = (series || []).filter((s) => s.points && s.points.some((p) => p.v !== null));
    this.domain = domain;
    this.draw();
  }

  // 指の動き・画面幅の変化は1秒に何十回も来る。1コマに1回だけ描く
  _scheduleDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
  }

  setTooltipEl(el) {
    this.tooltip = el;
  }

  _bind() {
    const move = (ev) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      if (x < 0 || x > rect.width) return this._clearHover();
      this.hover = x;
      this._scheduleDraw();
    };
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerdown', move);
    this.canvas.addEventListener('pointerleave', () => this._clearHover());
    this.canvas.addEventListener('pointercancel', () => this._clearHover());

    // 非表示のまま描くと幅0の絵ができあがる。表示された/回転した瞬間に描き直す。
    // スマホはスクロールでアドレスバーが出入りするたびに resize が来るので、
    // window の resize ではなく「グラフの幅が変わったとき」だけ描き直す
    if ('ResizeObserver' in window) {
      let lastW = 0;
      this.observer = new ResizeObserver((entries) => {
        const w = Math.round(entries[0].contentRect.width);
        // 隠れたら幅を忘れる。隠れている間の描き直し（データ・画面の色の変更）は飛ばしているので、
        // 同じ幅で出てきたときも描き直す
        if (!w) { lastW = 0; return; }
        if (w !== lastW) { lastW = w; this.draw(); }
      });
      this.observer.observe(this.canvas);
    } else {
      this.onResize = () => this._scheduleDraw();
      window.addEventListener('resize', this.onResize);
    }
  }

  // 候補一覧のように作り直すグラフは、捨てる前に見張りを外す（外さないと画面の外で描き続ける）
  destroy() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.observer) this.observer.disconnect();
    if (this.onResize) window.removeEventListener('resize', this.onResize);
  }

  _clearHover() {
    this.hover = null;
    if (this.tooltip) this.tooltip.hidden = true;
    this._scheduleDraw();
  }

  _bounds() {
    let tMin = Infinity, tMax = -Infinity, vMin = Infinity, vMax = -Infinity;
    for (const s of this.series) {
      for (const p of s.points) {
        if (p.t < tMin) tMin = p.t;
        if (p.t > tMax) tMax = p.t;
        if (p.v === null) continue;
        if (p.v < vMin) vMin = p.v;
        if (p.v > vMax) vMax = p.v;
      }
    }
    if (!Number.isFinite(vMin)) return null;
    if (this.domain) { tMin = this.domain.from; tMax = this.domain.to; }
    if (vMin === vMax) { vMin -= 1; vMax += 1; }
    // 上下に少し余白。線が枠に張り付くと読みにくい
    const pad = (vMax - vMin) * 0.12;
    return { tMin, tMax, vMin: Math.max(0, vMin - pad), vMax: vMax + pad };
  }

  draw() {
    if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
    const c = this.canvas;
    const box = c.getBoundingClientRect();
    if (!box.width) return;   // 非表示の間は描かない。表示されたら幅の変化で描き直す
    const w = box.width;
    const h = this.height;
    const dpr = DPR();
    // 大きさを代入すると同じ値でも描画領域を作り直すので、変わったときだけにする
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (c.width !== pw) c.width = pw;
    if (c.height !== ph) c.height = ph;
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const style = getComputedStyle(c);
    const ink = cssVar(style, '--text-muted', '#898781');
    const grid = cssVar(style, '--grid', '#e1e0d9');
    const axis = cssVar(style, '--axis', '#c3c2b7');
    const surface = cssVar(style, '--surface-1', '#fcfcfb');
    const colors = this.series.map((s) => resolveColor(style, s.color));

    const b = this._bounds();
    if (!b) {
      ctx.fillStyle = ink;
      ctx.font = '13px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';   // 前の描画の設定が残るので毎回決める
      ctx.fillText('データがありません', w / 2, h / 2);
      return;
    }

    // 右側は最新値の直接ラベル用に広めに空ける
    const padL = 6, padR = 74, padT = 10, padB = 20;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const xOf = (t) => padL + ((t - b.tMin) / Math.max(1, b.tMax - b.tMin)) * plotW;
    const yOf = (v) => {
      const r = (v - b.vMin) / Math.max(1e-9, b.vMax - b.vMin);
      const rr = this.opts.invertY ? r : 1 - r;
      return padT + rr * plotH;
    };

    // --- 目盛り（4本の水平線。控えめに） ---
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    // 背の低いグラフ（候補一覧のランキングなど）は目盛りを上下2本にして、数字を重ねない
    const ticks = plotH < 70 ? 1 : 4;
    for (let i = 0; i <= ticks; i++) {
      const v = b.vMin + ((b.vMax - b.vMin) * i) / ticks;
      const y = yOf(v);
      ctx.strokeStyle = grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.textAlign = 'left';
      ctx.fillText(this.opts.format(v), padL + plotW + 6, y);
    }

    // --- x軸の日付（左端と右端だけ。中身を邪魔しない） ---
    ctx.strokeStyle = axis;
    ctx.beginPath();
    ctx.moveTo(padL, Math.round(padT + plotH) + 0.5);
    ctx.lineTo(padL + plotW, Math.round(padT + plotH) + 0.5);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.textBaseline = 'top';
    // 1年近い範囲（全期間）は、年を付けないと何年前からか分からない
    const withYear = b.tMax - b.tMin > 300 * DAY_MS;
    ctx.textAlign = 'left';
    ctx.fillText(fmtDate(b.tMin, withYear), padL, padT + plotH + 5);
    ctx.textAlign = 'right';
    ctx.fillText(fmtDate(b.tMax, withYear), padL + plotW, padT + plotH + 5);

    // --- 線本体 ---
    this.series.forEach((s, i) => {
      ctx.strokeStyle = colors[i];
      // Keepaと同じく細い線で、値が変わるまで水平に保つ階段（カクカク）で描く。
      // 斜めに結ぶと「いつ値が変わったか」が読めない
      ctx.lineWidth = 1.25;
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'butt';
      ctx.setLineDash(s.dashed ? [6, 3] : []);   // 短いと点線に見えて色が分かりにくい
      ctx.beginPath();
      tracePoints(ctx, s.points, xOf, yOf, 1 / dpr, s.hold === false ? undefined : padL + plotW);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // --- 最新値を線の右端に直接書く（凡例と色だけに頼らないため） ---
    this.series.forEach((s, i) => {
      const last = lastPoint(s.points);
      if (!last) return;
      // 今も続いている値は右端まで線を伸ばしているので、点も右端に置く（在庫切れで終わった線は最後の点）
      const lasting = s.hold !== false && s.points.at(-1) === last;
      const x = lasting ? padL + plotW : Math.min(xOf(last.t), padL + plotW);
      const y = yOf(last.v);
      ctx.fillStyle = surface;
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = colors[i];
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    });

    // --- ホバー（十字線＋吹き出し） ---
    if (this.hover !== null && this.tooltip) {
      const t = b.tMin + ((this.hover - padL) / Math.max(1, plotW)) * (b.tMax - b.tMin);
      ctx.strokeStyle = axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      const hx = Math.max(padL, Math.min(padL + plotW, this.hover));
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      const rows = [];
      this.series.forEach((s, i) => {
        const ended = s.hold === false && t > s.points.at(-1).t + DAY_MS;
        const p = ended ? null : valueAt(s.points, t);
        rows.push(`<span class="tt-key"><i style="background:${s.color}"></i>${s.label}</span>`
          + `<span class="tt-val">${p === null ? '—' : this.opts.format(p)}</span>`);
        if (p !== null) {
          const y = yOf(p);
          ctx.fillStyle = surface;
          ctx.beginPath(); ctx.arc(hx, y, 5.5, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = colors[i];
          ctx.beginPath(); ctx.arc(hx, y, 3.5, 0, Math.PI * 2); ctx.fill();
        }
      });
      this.tooltip.innerHTML = `<div class="tt-date">${fmtDate(t, true)}</div>${rows.join('')}`;
      this.tooltip.hidden = false;
      const tw = this.tooltip.offsetWidth || 140;
      this.tooltip.style.left = Math.max(0, Math.min(w - tw, hx - tw / 2)) + 'px';
      this.tooltip.style.top = '0px';
    }
  }
}

/**
 * 階段状の線の経路を作る。null の点で線を切る（在庫切れ期間）。endX を渡すと最後の値を右端まで伸ばす。
 * 全期間のランキングは数万点あり、1画素に何十点も重なる。画素の列ごとに
 * 「最初・最小・最大・最後」の点だけを結ぶと、見た目は同じまま線の数が画面幅の数倍で済む
 */
export function tracePoints(ctx, points, xOf, yOf, colWidth, endX) {
  let pen = false;
  let col = NaN, n = 0;
  let px = 0, py = 0;   // 直前に描いた点
  let fx, fy, lx, ly, loX, loY, loI, hiX, hiY, hiI, fI, lI;
  // 階段: 次の点の時刻までは前の値のまま水平に進み、そこで縦に変わる（Keepaの絵と同じ）
  const to = (x, y) => {
    if (!pen) { ctx.moveTo(x, y); pen = true; }
    else {
      if (x !== px) ctx.lineTo(x, py);
      if (y !== py) ctx.lineTo(x, y);
    }
    px = x; py = y;
  };
  const flush = () => {
    if (!n) return;
    to(fx, fy);
    // 最小と最大は時刻の順に結ぶ。最初・最後の点と同じなら重ねて描かない
    const [aI, aX, aY, bI, bX, bY] = loI <= hiI
      ? [loI, loX, loY, hiI, hiX, hiY] : [hiI, hiX, hiY, loI, loX, loY];
    if (aI !== fI && aI !== lI) to(aX, aY);
    if (bI !== fI && bI !== lI && bI !== aI) to(bX, bY);
    if (lI !== fI) to(lx, ly);
    n = 0;
  };
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    // 在庫切れ（null）になった時刻まで前の値を伸ばしてから線を切る
    if (p.v === null) { flush(); if (pen) to(xOf(p.t), py); pen = false; col = NaN; continue; }
    const x = xOf(p.t), y = yOf(p.v);
    const c = Math.floor(x / colWidth);
    if (c !== col) { flush(); col = c; }
    if (!n) { fx = x; fy = y; fI = i; loX = hiX = x; loY = hiY = y; loI = hiI = i; }
    if (y < loY) { loX = x; loY = y; loI = i; }
    if (y > hiY) { hiX = x; hiY = y; hiI = i; }
    lx = x; ly = y; lI = i; n++;
  }
  flush();
  // 最後の値は今も続いているので、右端まで伸ばす
  if (pen && endX !== undefined && endX > px) ctx.lineTo(endX, py);
}

function lastPoint(points) {
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].v !== null) return points[i];
  }
  return null;
}

// 指定時刻の「その時点で有効だった値」。Keepaの履歴は階段状なので直近の点を拾う。
// 点は時刻順に並んでいるので二分探索で探す（全期間のランキングは数万点ある）
export function valueAt(points, t) {
  let lo = 0, hi = points.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  return found < 0 ? null : points[found].v;
}

function fmtDate(ms, withYear) {
  const d = new Date(ms);
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return withYear ? `${d.getFullYear()}/${md}` : md;
}
