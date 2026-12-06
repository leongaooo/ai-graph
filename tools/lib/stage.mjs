/**
 * stage — 把一个 VisualSpec 渲染成"活"的视觉窗口（自包含 HTML + Canvas）。
 *
 * 与 figure（SVG）的分工：
 *   figure 是印刷品：任何地方打开都完整、能导出、能进邮件。
 *   stage  是展台：只在产品里出现，负责第一眼的冲击力和可探索性。
 *
 * 铁律仍是零运行时依赖，所以不引 Three.js / OGL，用 Canvas 2D 手绘体积光：
 * 横向与纵向同时高斯衰减的精灵图，边界天然归零。
 * 踩过的坑：分档矩形叠加会露出硬边（像试管）；clip 会给光一个"物体边界"；
 * 纵向亮带用 fillRect 会留下矩形色块。要么全程用精灵图，要么不要做。
 *
 * 坐标系：一律在 1200×675 的逻辑空间里画，用 setTransform 统一缩放，
 * 所以在任何容器宽度下布局都不会错位。
 */

const DESIGN = { w: 1200, h: 675 };

const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** 从 spec 抽出画这张图真正需要的几样东西，别的一概不看 */
export function readStageData(spec) {
  const entities = (spec.semantic?.entities ?? [])
    .filter(item => Number.isFinite(item.lineCount) && item.lineCount > 0)
    .map(item => ({
      label: item.label,
      lines: item.lineCount,
      files: item.fileCount ?? 0,
      layer: item.layer ?? ''
    }))
    .sort((a, b) => b.lines - a.lines);

  if (!entities.length) throw new Error('stage：spec 里没有可用的 lineCount 实体');

  const total = entities.reduce((sum, item) => sum + item.lines, 0);
  const top = entities[0];
  const share = Math.round((top.lines / total) * 100);
  const files = entities.reduce((sum, item) => sum + item.files, 0);
  const layerCount = new Set(entities.map(item => item.layer).filter(Boolean)).size;

  // 标题写结论，不写名词。
  const headline = share >= 40
    ? `${share}% 的代码堆在 ${top.label} 一个模块里`
    : `${entities.length} 个模块里，${top.label} 最重（${share}%）`;

  return {
    bars: entities,
    headline,
    kicker: `REPO STRUCTURE · ${spec.copy?.title ?? spec.id ?? ''}`,
    sub: [
      `${files} 文件`,
      `${(total / 1000).toFixed(1)}k 行`,
      `${entities.length} 模块`,
      layerCount ? `${layerCount} 层` : null,
      '光的高度 = 行数（√ 压缩）'
    ].filter(Boolean).join(' · ')
  };
}

const RUNTIME = String.raw`
const D = __DATA__;
const W = 1200, H = 675, FLOOR = 524, MAXH = 326;
const N = D.bars.length, SQ = Math.sqrt(D.bars[0].lines);
const hOf = v => Math.pow(v, 0.5) / SQ * MAXH;
const LEFT = 150, RIGHT = 120;
const STEP = (W - LEFT - RIGHT) / Math.max(1, N - 1);
const xOf = i => LEFT + STEP * i;
const BG = '#030507';

const cv = document.getElementById('stage');
const g = cv.getContext('2d');
let hover = -1, px = 0, t0 = performance.now();

function sprite(rgb) {
  const S = 192, off = document.createElement('canvas');
  off.width = S; off.height = S;
  const x = off.getContext('2d'), img = x.createImageData(S, S);
  for (let j = 0; j < S; j++) {
    const v = j / (S - 1);
    const rise = Math.min(1, v / 0.055);
    const fall = (0.52 + 0.48 * Math.pow(v, 0.8)) * Math.pow(rise, 1.6);
    for (let i = 0; i < S; i++) {
      const u = (i / (S - 1)) * 2 - 1;
      const a = Math.exp(-Math.pow(u * 2.75, 2)) * fall;
      const k = (j * S + i) * 4;
      img.data[k] = rgb[0]; img.data[k + 1] = rgb[1]; img.data[k + 2] = rgb[2];
      img.data[k + 3] = Math.round(Math.min(1, a) * 255);
    }
  }
  x.putImageData(img, 0, 0);
  return off;
}
const SP = {
  deep: sprite([20, 112, 100]), mid: sprite([48, 178, 158]),
  lit: sprite([128, 236, 214]), core: sprite([214, 255, 248])
};

function beam(i, mirror, time) {
  const bar = D.bars[i], x = xOf(i), h = hOf(bar.lines);
  const main = i === 0, r = Math.pow(bar.lines / D.bars[0].lines, 0.5);
  const br = 0.93 + 0.07 * Math.sin(time * 0.6 - i * 0.6);
  const dim = (hover >= 0 && hover !== i) ? 0.20 : 1;
  const w0 = main ? 26 : 16 + 7 * r;
  g.save();
  if (mirror) { g.translate(0, FLOOR * 2); g.scale(1, -1); }
  g.globalCompositeOperation = 'lighter';
  const put = (s, k, al) => { g.globalAlpha = dim * br * al; g.drawImage(s, x - w0 * k, FLOOR - h, w0 * 2 * k, h); };
  put(SP.deep, 2.9, main ? 0.20 : 0.085 + 0.06 * r);
  put(SP.mid, 1.65, main ? 0.24 : 0.10 + 0.09 * r);
  put(SP.lit, 0.78, main ? 0.34 : 0.13 + 0.13 * r);
  put(SP.core, 0.26, main ? 0.46 : 0.18 + 0.18 * r);
  if (!mirror) {
    for (let k = 0; k < 2; k++) {
      const ph = ((time * 0.11 + i * 0.07 + k * 0.5) % 1);
      const y = FLOOR - ph * h, bw = w0 * 1.75, bh = Math.max(70, h * 0.34);
      g.globalAlpha = dim * br * (main ? 0.10 : 0.035) * Math.sin(ph * Math.PI);
      g.drawImage(SP.core, x - bw / 2, y - bh / 2, bw, bh);
    }
  }
  g.restore();
}

function frame(now) {
  const time = (now - t0) / 1000;
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1;
  g.clearRect(0, 0, W, H);
  g.fillStyle = BG; g.fillRect(0, 0, W, H);
  const rg = g.createRadialGradient(W * 0.44 + px * 8, FLOOR - 250, 0, W * 0.46, FLOOR - 10, 900);
  rg.addColorStop(0, 'rgba(14,44,44,0.92)');
  rg.addColorStop(0.40, 'rgba(6,15,17,0.95)');
  rg.addColorStop(1, 'rgba(3,5,7,1)');
  g.fillStyle = rg; g.fillRect(0, 0, W, H);

  g.save(); g.filter = 'blur(9px)'; g.globalAlpha = 0.30;
  for (let i = N - 1; i >= 0; i--) beam(i, true, time);
  g.restore();

  const fade = g.createLinearGradient(0, FLOOR - 6, 0, FLOOR + 140);
  fade.addColorStop(0, 'rgba(3,5,7,0)');
  fade.addColorStop(0.35, 'rgba(3,5,7,0.62)');
  fade.addColorStop(1, 'rgba(3,5,7,1)');
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = fade; g.fillRect(0, FLOOR - 6, W, 146);

  g.globalCompositeOperation = 'lighter';
  const fl = g.createLinearGradient(0, FLOOR - 16, 0, FLOOR + 4);
  fl.addColorStop(0, 'rgba(120,240,216,0)');
  fl.addColorStop(0.7, 'rgba(130,245,220,' + (0.12 + 0.02 * Math.sin(time * 0.7)) + ')');
  fl.addColorStop(1, 'rgba(120,240,216,0)');
  g.fillStyle = fl; g.fillRect(0, FLOOR - 16, W, 20);
  g.globalCompositeOperation = 'source-over';

  for (let i = N - 1; i >= 0; i--) beam(i, false, time);

  g.strokeStyle = 'rgba(150,235,220,0.14)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, FLOOR + 0.5); g.lineTo(W, FLOOR + 0.5); g.stroke();

  g.globalAlpha = 1; g.textAlign = 'left';
  g.font = '500 10.5px "Helvetica Neue",system-ui,sans-serif';
  g.fillStyle = 'rgba(150,225,212,0.55)';
  g.fillText(D.kicker, LEFT, 56);
  g.font = '600 36px "Songti SC","Source Han Serif SC",serif';
  g.fillStyle = 'rgba(236,255,251,0.96)';
  g.fillText(D.headline, LEFT - 2, 104);
  g.font = '400 12.5px "PingFang SC",system-ui,sans-serif';
  g.fillStyle = 'rgba(150,205,198,0.5)';
  g.fillText(D.sub, LEFT, 128);

  g.textAlign = 'center';
  for (let i = 0; i < N; i++) {
    const bar = D.bars[i], h = hOf(bar.lines), top = FLOOR - h, x = xOf(i), main = i === 0;
    const r = Math.pow(bar.lines / D.bars[0].lines, 0.5);
    g.font = '300 ' + (main ? 27 : (11 + 8.5 * r)) + 'px "Helvetica Neue",system-ui,sans-serif';
    g.fillStyle = main ? 'rgba(240,255,252,0.98)' : 'rgba(186,238,230,' + (0.44 + 0.40 * r).toFixed(2) + ')';
    g.fillText(bar.lines >= 10000 ? (bar.lines / 1000).toFixed(1) + 'k' : String(bar.lines), x, top - (main ? 22 : 11));
    g.font = '400 10.5px "PingFang SC",system-ui,sans-serif';
    g.fillStyle = (hover === i) ? 'rgba(215,255,248,0.96)' : 'rgba(180,232,224,0.50)';
    g.fillText(bar.label, x, FLOOR + 30);
    g.font = '400 9.5px "PingFang SC",system-ui,sans-serif';
    g.fillStyle = 'rgba(150,205,198,0.28)';
    g.fillText((bar.files || 0) + ' 文件', x, FLOOR + 44);
  }
  requestAnimationFrame(frame);
}

function resize() {
  const host = cv.parentElement;
  const avail = Math.max(320, host.clientWidth || W);
  const cssW = Math.min(W, avail);
  const cssH = Math.round(cssW * H / W);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(cssW * dpr);
  cv.height = Math.round(cssH * dpr);
  cv.style.width = cssW + 'px';
  cv.style.height = cssH + 'px';
  const s = (cssW / W) * dpr;
  g.setTransform(s, 0, 0, s, 0, 0);
}

cv.addEventListener('mousemove', e => {
  const b = cv.getBoundingClientRect();
  const k = W / b.width;
  const x = (e.clientX - b.left) * k, y = (e.clientY - b.top) * k;
  px = (x / W - 0.5) * 2;
  hover = -1;
  for (let i = 0; i < N; i++) {
    if (Math.abs(x - xOf(i)) < 30 && y < FLOOR + 18 && y > hOf(D.bars[i].lines) - 56) { hover = i; break; }
  }
});
cv.addEventListener('mouseleave', () => { hover = -1; });
addEventListener('resize', resize);
resize();
requestAnimationFrame(frame);
`;

export function buildStageHtml(spec, { width = DESIGN.w, height = DESIGN.h } = {}) {
  const data = readStageData(spec);
  const payload = JSON.stringify(data);
  const runtime = RUNTIME.replace('__DATA__', payload);

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(data.headline)}</title>
<style>
  html,body{margin:0;background:#030507;overflow:hidden}
  body{width:100%;display:grid;place-items:center;min-height:100vh}
  .wrap{width:100%;max-width:${width}px}
  canvas{display:block;width:100%}
  .fallback{display:none;color:#9fd8ce;font:13px/1.6 "PingFang SC",sans-serif;padding:24px}
</style></head>
<body>
<div class="wrap">
  <canvas id="stage" role="img" aria-label="${esc(data.headline)}"></canvas>
  <div class="fallback">这个视觉窗口需要开启 JavaScript。静态版本见同名 .svg，内容等价。</div>
</div>
<script>${runtime}</script>
</body></html>`;
}