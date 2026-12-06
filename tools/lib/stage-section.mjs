// WebGL2 剖面展台：换一种读法，不是换一层皮。
//
// 地景版（stage-gl）回答的是"哪个模块最重"——横向比宽度，纵向比高度，
// 一句话读完。但它答不了第二个问题：**这些代码分几层堆着，每层里谁占了大头**。
// 一个仓库的复杂度不在单个模块多大，而在层与层之间怎么失衡：
// 有的仓库应用层一个模块吃满 56%，核心层却碎成十几个小文件；有的反过来。
//
// 所以剖面不换渲染，换编码轴：
//   · 横向仍然是"这一层内部的占比"，横看是一条层，一眼看到层内谁最重
//   · 纵向变成"层"——每一层一条带，带厚 = 这一层的行数占比
//   · 柱高 = 层内比重，不跟全局比，跟同层的兄弟比
// 三层信息（全局占比 / 层体量 / 层内失衡）在同一张图上互不干扰，
// 这是堆叠柱状图做不到的——堆叠柱把三层压成一根柱子的三段，读起来互相抵消。
//
// 渲染仍然走体积积分：光从每层的底面往上涌，层与层之间有暗缝，
// 缝里的空气比层里稀，光穿过时会被吸收一点——这一笔只有体积光做得出，
// 2D 的图层叠加做出来就是一条灰带。

const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2  uRes;
uniform vec2  uSize;
uniform float uTime;
uniform float uEnter;
uniform int   uActive;      // 选中的层序号，-1 表示没有
__DATA__

out vec4 outColor;

float hash(vec2 p){
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

float density(vec2 p, float z){
  float a = 0.0;
  // 剖面比地景浅：层是薄的，透视衰减太狠会把后面几层直接吃掉
  float persp = 1.0 - 0.72 * z;

  for (int i = 0; i < __NB__; i++) {
    vec4  b  = BARS[i];
    float y0 = b.w;                          // 层底
    float h  = (y0 - b.z) * uEnter;          // 层底到柱顶
    float dy = y0 - p.y;                     // 从层底往上量
    if (dy < -30.0 || dy > h + 46.0) continue;

    // 层序号不单独传：跟层体的底面比一下就知道这根柱归哪一层
    int lay = -1;
    for (int j = 0; j < __NL__; j++) {
      if (abs(LAYERS[j].z - y0) < 1.0) { lay = j; break; }
    }
    // 亮度由柱宽推：宽的那根本来就占得多
    float bw = clamp(b.y / 150.0, 0.35, 1.0);

    float cx = b.x + b.y * 0.5;
    float dx = p.x - cx;

    // 亮芯跟柱宽走但封顶：整根宽柱全亮会糊成一堵墙，把层名和标题一起吃掉。
    // 再挂一个跟层高联动的上限：层高只有一百多像素，柱宽若也到一百，
    // 宽高比接近 1:1，柱子就成了一个圆团，看不出"从底往上长"。
    float rCap  = min(R_CAP, max(13.0, h * 0.26));
    float r     = clamp(b.y * 0.30, 12.0, rCap) * (1.0 + 0.08 * z);
    float halfW = max(b.y * 0.5, 1.6);

    // 层底收边要软：光是从层底渗上来的，不是被切成一个方块
    float vert = smoothstep(-24.0, 1.0, dy) * (1.0 - smoothstep(h * 0.955, h * 1.012, dy));

    float radial = exp(-(dx * dx) / (r * r))
                 + 0.46 * exp(-(dx * dx) / (r * r * 0.34));
    // 柱宽超出亮芯的部分留一层淡雾，宽度编码才读得出来
    radial += 0.14 * exp(-(dx * dx) / (halfW * halfW) * 2.6);

    float dim = (uActive >= 0 && lay != uActive) ? 0.15 : 1.0;
    float hot = (uActive >= 0 && lay == uActive) ? 1.75 : 1.0;
    float mass = clamp(b.y / 110.0, 0.42, 1.15);

    a += radial * vert * bw * persp * dim * hot * mass;

    // 顶沿：一层里最高的那根柱子顶出一条亮线，层的轮廓才立得住
    float cap = exp(-pow((dy - h) / max(2.2, h * 0.018), 2.0));
    float capW = exp(-(dx * dx) / (r * r) * 5.0);
    a += cap * capW * bw * 1.9 * persp * dim * hot * clamp(b.y / 72.0, 0.22, 1.0);
  }
  return a;
}

void main(){
  vec2 p = vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y) * uSize;

  const int STEPS = 24;
  float jitter = hash(gl_FragCoord.xy + fract(uTime) * 137.0) * (0.55 / float(STEPS));
  float acc = 0.0;
  float T = 1.0;

  for (int s = 0; s < STEPS; s++) {
    float z = (float(s) + jitter) / float(STEPS);
    float d = density(p, z);
    // 单层低频噪声，沿竖向缓慢漂移：层里的空气是流动的，不是一块静止的花纹。
    // 高频噪声在半分辨率下会放大成马赛克，屏幕上一"脏"就全废。
    float turb = 0.90 + 0.20 * (noise(p * 0.024 + vec2(0.0, -uTime * 0.30)) - 0.5);
    d *= turb;
    float a = d * A_GAIN;
    acc += a * T;
    T *= (1.0 - a);
    if (T < 0.02) break;
  }

  // 每层先有一块极淡的"体"。光柱只解释了层里谁重，没解释层本身有多大——
  // 少了这块底，层与层之间的空白就是纯黑，读者看不出"这是五层"。
  for (int i = 0; i < __NL__; i++) {
    vec4 lb = LAYERS[i];
    float dy = lb.z - p.y;
    if (dy < -6.0 || dy > lb.w + 6.0) continue;
    float fy = smoothstep(-6.0, 2.0, dy) * (1.0 - smoothstep(lb.w - 6.0, lb.w + 6.0, dy));
    float ww = lb.w;
    float fx = smoothstep(lb.x - ww * 0.05, lb.x + ww * 0.15, p.x)
             * (1.0 - smoothstep(lb.x + ww - ww * 0.20, lb.x + ww + ww * 0.30, p.x));
    // 层体内部要有流动：静止的矩形一眼就是"画的"
    fx *= 0.84 + 0.16 * noise(vec2(p.x * 0.006, p.y * 0.018 - uTime * 0.08));
    // 越往层顶越淡：层是一层一层压上去的，上面那层没底下实
    fy *= 1.0 - 0.45 * smoothstep(lb.w * 0.35, lb.w, dy);
    float dimL = (uActive >= 0 && i != uActive) ? 0.30 : 1.0;
    float hotL = (uActive >= 0 && i == uActive) ? 2.2 : 1.0;
    // 贴着层底稍浓一点：层与层的界面本来就更实
    float floorSide = 1.0 + 0.9 * exp(-pow(dy / 7.0, 2.0));
    acc += fy * fx * floorSide * BODY_K * uEnter * dimL * hotL;
  }

  // 层底渗光：每一层的底边不是一条线，是一片被照亮的地板。
  // 必须并进 acc 走同一条 tone map，叠在后面会超过 1 被硬截断成白边。
  for (int i = 0; i < __NB__; i++) {
    vec4  b  = BARS[i];
    float dy = b.w - p.y;
    float band = exp(-pow(dy / 17.0, 2.0));
    float cx = b.x + b.y * 0.5;
    float dim = (uActive >= 0 && abs(LAYERS[uActive].z - b.w) > 1.0) ? 0.18 : 1.0;
    float bw2 = clamp(b.y / 150.0, 0.35, 1.0);
    float spread = exp(-pow((p.x - cx) / min(b.y * 0.9, 46.0), 2.0));
    acc += band * spread * bw2 * 0.20 * uEnter * dim;
  }

  // 稀薄处偏青蓝，浓密处烧成白——介质对不同波长的散射不一样
  float core = smoothstep(0.05, 0.85, acc);
  vec3 col = mix(vec3(0.07, 0.66, 0.59), vec3(0.96, 1.0, 0.98), core) * acc;
  col *= vec3(0.86, 1.0, 0.94);

  // Reinhard：exp 会把青绿压成灰蓝，光看起来像蒙了层土
  col = col / (1.0 + col) * 1.95;

  // 一点环境光，纯黑会让整张图死掉
  col += vec3(0.004, 0.010, 0.011);

  // 抖动消色阶
  col += (hash(gl_FragCoord.xy + uTime) - 0.5) * 0.012;

  vec2 q = gl_FragCoord.xy / uRes - 0.5;
  col *= 1.0 - 0.55 * dot(q, q);
  outColor = vec4(col, 1.0);
}
`;

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function buildStageSectionHtml(spec, options = {}) {
  return html(readStageData(spec), options);
}

// 与 stage.mjs / stage-gl.mjs 同一套数据契约：只换分组方式，不另算一套数
export function readStageData(spec) {
  const entities = (spec.semantic?.entities ?? [])
    .filter((item) => Number.isFinite(item.lineCount) && item.lineCount > 0)
    .map((item) => ({
      label: item.label,
      lines: item.lineCount,
      files: item.fileCount ?? 0,
      layer: item.layer || 'other',
    }))
    .sort((a, b) => b.lines - a.lines);

  const total = entities.reduce((sum, item) => sum + item.lines, 0) || 1;
  const files = entities.reduce((sum, item) => sum + item.files, 0);

  const map = new Map();
  for (const e of entities) {
    if (!map.has(e.layer)) map.set(e.layer, { name: e.layer, lines: 0, files: 0, modules: [] });
    const g = map.get(e.layer);
    g.lines += e.lines;
    g.files += e.files;
    g.modules.push(e);
  }
  // 层按体量从大到小；绘制时第一个落在最底，整体重心压在下方，像真的堆积
  const layers = [...map.values()].sort((a, b) => b.lines - a.lines);

  const topLayer = layers[0];
  const share = topLayer ? Math.round((topLayer.lines / total) * 100) : 0;
  const topModule = topLayer?.modules[0];

  return {
    layers,
    share,
    headline: topLayer
      ? `${share}% 的代码挤在 ${topLayer.name} 一层，${topLayer.modules.length} 个模块分`
      : '这个仓库里没有可画的模块',
    lede: topLayer
      ? `的代码挤在 ${topLayer.name} 一层里，${topLayer.modules.length} 个模块分`
      : '这个仓库里没有可画的模块',
    aside: topModule
      ? `这一层最重的是 ${topModule.label}，${topModule.files} 个文件`
      : '',
    repo: spec.copy?.repo ?? spec.copy?.title ?? spec.id ?? '',
    meta: [
      `${files} 文件`,
      `${(total / 1000).toFixed(1)}k 行`,
      `${entities.length} 模块`,
      `${layers.length} 层`,
    ].join(' · '),
    empty: entities.length === 0,
  };
}

function html(data, { width = 1180 } = {}) {
  const payload = JSON.stringify(data);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#030507">
<title>${escapeHtml(data.headline)}</title>
<style>
  html,body{margin:0;height:100%;background:#030507;overflow:hidden;
    font-family:"PingFang SC",system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
  .stage{position:fixed;inset:0;display:flex;justify-content:center}
  .col{position:relative;width:100%;max-width:${width}px;height:100%}
  canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
  .hud,.bands,.tip,.sheet{position:absolute}

  .hud{pointer-events:none}
  .kicker{font-size:9.5px;letter-spacing:.16em;color:rgba(126,232,255,.62)}
  .repo{margin-top:6px;font-size:13px;font-weight:600;color:rgba(236,255,251,.94);
    text-shadow:0 0 16px rgba(70,220,255,.35)}
  .big{font-family:"Songti SC","Source Han Serif SC",serif;line-height:.9;font-weight:300;
    color:#f4fffd;text-shadow:0 0 26px rgba(140,240,255,.60),0 0 72px rgba(60,190,220,.30)}
  .lede{color:rgba(226,250,252,.93)}
  .meta{color:rgba(150,208,214,.56)}
  .aside{margin-top:12px;color:rgba(140,230,240,.50);line-height:1.5}

  /* 窄屏：文字在上，剖面铺满下半。手机上只有一条轴是真能比的，别硬塞并排 */
  .hud{left:18px;right:18px;top:0}
  .kicker{margin-top:44px}
  .big{margin-top:34px;font-size:112px}
  .lede{margin-top:14px;font-size:15px}
  .meta{margin-top:7px;font-size:11px}
  .aside{display:none}

  /* 宽屏：左图右文。剖面是横着长的东西，竖着堆文字只会把它压扁 */
  .col.wide .hud{left:auto;right:calc(4% + 6px);top:50%;transform:translateY(-50%);width:34%}
  .col.wide .kicker{margin-top:0}
  .col.wide .big{margin-top:22px;font-size:104px}
  .col.wide .lede{margin-top:16px;font-size:17.5px;line-height:1.5}
  .col.wide .meta{margin-top:10px;font-size:12px}
  .col.wide .aside{display:block;font-size:13px}

  .lb{position:absolute;transform:translateY(-100%);font-size:10px;letter-spacing:.08em;
    color:rgba(198,244,250,.66);white-space:nowrap;transition:color .18s,opacity .18s;
    padding:2px 16px 3px 5px;margin-left:-5px;
    background:linear-gradient(90deg,rgba(3,5,7,.82),rgba(3,5,7,.44) 52%,rgba(3,5,7,0));
    text-shadow:0 1px 6px rgba(0,0,0,.95),0 0 14px rgba(0,0,0,.7)}
  .lb.on{color:rgba(230,255,255,.99)}
  .lb i{font-style:normal;opacity:.62;margin-left:7px;font-size:9px}

  .tip{left:0;right:0;text-align:center;font-size:10.5px;color:rgba(140,195,200,.32);
    transition:opacity .2s}
  .tip.hide{opacity:0}
  .sheet{left:12px;right:12px;bottom:16px;padding:12px 14px;border-radius:10px;
    background:rgba(8,18,22,.86);border:1px solid rgba(130,230,246,.20);
    backdrop-filter:blur(8px);opacity:0;transform:translateY(8px);
    transition:opacity .2s,transform .2s}
  .sheet.show{opacity:1;transform:none}
  .sheet b{display:block;font-size:15px;font-weight:600;color:rgba(235,255,251,.97)}
  .sheet span{display:block;margin-top:4px;font-size:11.5px;color:rgba(156,212,216,.72);line-height:1.55}
  .col.wide .sheet{left:auto;right:calc(4% + 6px);width:34%;bottom:8%}
  .err{position:absolute;inset:0;display:none;place-items:center;text-align:center;color:#cfe}
  .err.on{display:grid}
</style></head>
<body>
<div class="stage"><div class="col">
  <canvas id="gl"></canvas>
  <div class="hud">
    <div class="kicker">REPO SECTION</div>
    <div class="repo"></div>
    <div class="big"></div>
    <div class="lede"></div>
    <div class="meta"></div>
    <div class="aside"></div>
  </div>
  <div class="bands" id="bands"></div>
  <div class="tip" id="tip">按住一层看构成</div>
  <div class="sheet" id="sheet"><b></b><span></span></div>
  <div class="err" id="err"><div><div style="font-size:25px;font-family:'Songti SC',serif">光没点着</div>
  <div id="errmsg" style="margin-top:10px;font-size:11px;opacity:.6;max-width:80vw;word-break:break-all">这个浏览器没有 WebGL2</div></div></div>
</div></div>
<script type="module">
// 出错就写在脸上：宁可露出一行丑字，也不要一块神秘的黑屏
window.onerror = (m) => {
  document.getElementById('err').classList.add('on');
  document.getElementById('errmsg').textContent = String(m).slice(0, 140);
};
const VERT = ${JSON.stringify(VERT)};
const FRAG = ${JSON.stringify(FRAG)};

const D = ${payload};

function esc(v) {
  return String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

document.querySelector('.repo').textContent = D.repo;
document.querySelector('.big').textContent = D.share + '%';
document.querySelector('.lede').textContent = D.lede;
document.querySelector('.meta').textContent = D.meta;
document.querySelector('.aside').textContent = D.aside;

const col = document.querySelector('.col');
const bandsEl = document.getElementById('bands');
const tip = document.getElementById('tip');
const sheet = document.getElementById('sheet');
const hud = document.querySelector('.hud');

// ---------- 布局 ----------
// 层带的位置每一帧都要用，但只在尺寸变化时重算——每帧重排 DOM 会把字体抖起来
// program 与它的 uniform 位置很早就声明：layout() 会顺手重建 program，
// 而 layout() 可能在任何时候被 resize 唤起，晚声明会撞上暂时性死区。
let prog = null, U = {}, aPos = -1, fragKey = '';
let VW = 1180, VH = 675, W = 1180, wide = true;
let PX0 = 60, PY0 = 80, PW = 700, PH = 540;
let bars = [], layerPos = [];   // layerPos: { yBottom, height, name, layer }

function layout() {
  const r = col.getBoundingClientRect();
  VW = r.width; VH = r.height;
  W = Math.min(VW, ${width});
  wide = VW >= 760;
  col.classList.toggle('wide', wide);

  if (wide) {
    // 左图右文：图占左侧 62%，从 10% 高一直铺到 92%
    PX0 = W * 0.04; PW = W * 0.66;
    PY0 = VH * 0.38; PH = VH * 0.56;
  } else {
    // 手机上文字吃掉上半，剖面留在下半——顶部那块是结论，不能省
    PX0 = W * 0.045; PW = W * 0.91;
    PY0 = VH * 0.38; PH = VH * 0.56;
  }

  computeBands();
  placeLabels();
  setType();

  tip.style.bottom = Math.round(VH * 0.022) + 'px';
  const s = Math.min(440, r.width) / r.width;
  const cv = document.getElementById('gl');
  cv.width = Math.max(1, Math.round(r.width * s * 0.62));
  cv.height = Math.max(1, Math.round(r.height * s * 0.62));
  if (typeof buildProgram === 'function') buildProgram();
}
addEventListener('resize', () => { layout(); });

// ---------- 分带 ----------
// 层高按行数占比分，但薄层不能真的薄成一条线：给个下限，
// 多出来的高度从最厚那层里扣——厚层有的是余量，薄层没有。
const GAP = 9;
function computeBands() {
  const n = D.layers.length;
  const usable = PH - GAP * (n - 1);
  const minH = Math.min(34, usable / n * 0.55);

  let hs = D.layers.map(l => l.lines / (D.layers.reduce((s, x) => s + x.lines, 0) || 1) * usable);
  hs = hs.map(h => Math.max(minH, h));
  const over = hs.reduce((a, b) => a + b, 0) - usable;
  if (over > 0) {
    // 从最大的一层里扣，扣到 0 为止
    const iMax = hs.indexOf(Math.max(...hs));
    hs[iMax] = Math.max(minH, hs[iMax] - over);
  }

  layerPos = [];
  bars = [];
  let y = PY0 + PH;                      // 最底层的底面
  D.layers.forEach((l, li) => {
    const h = hs[li];
    const yBottom = y;
    const maxLines = Math.max(...l.modules.map(m => m.lines));

    layerPos.push({ yBottom, height: h });

    // 层内横向铺开：横看是一条层，比的是层内谁重
    const inner = l.modules.reduce((s, m) => s + m.lines, 0) || 1;
    let acc = 0;
    for (const m of l.modules) {
      const w = Math.max(6, (m.lines / inner) * PW * 0.94);
      bars.push({
        x: PX0 + acc,
        w,
        h: h * 0.70 * (m.lines / maxLines),   // 层内归一：跟自己这一层的兄弟比
        bright: 0.42 + 0.34 * Math.min(1, (m.lines / inner) * 3.2),
        top: yBottom,
        lay: li,
        label: m.label,
        lines: m.lines,
        files: m.files,
        share: m.lines / inner,
      });
      acc += w;
      if (acc > PW) break;
    }
    y -= h + GAP;
  });
}

// ---------- 文字 ----------
function setType() {
  const px = (m, d) => Math.round(wide ? d : m);
  const big = document.querySelector('.big');
  big.style.fontSize = wide ? Math.round(W * 0.105) + 'px' : '112px';
}

const labels = [];
function placeLabels() {
  bandsEl.innerHTML = '';
  labels.length = 0;
  D.layers.forEach((l, i) => {
    const p = layerPos[i];
    if (!p) return;
    const el = document.createElement('div');
    el.className = 'lb';
    el.innerHTML = esc(l.name.toUpperCase()) +
      '<i>' + Math.round(l.lines / (D.layers.reduce((s, x) => s + x.lines, 0) || 1) * 100) + '%</i>';
    el.style.left = (PX0 + 2) + 'px';
    el.style.top = (p.yBottom - 2) + 'px';
    bandsEl.appendChild(el);
    labels.push(el);
  });
}

// ---------- WebGL ----------
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
if (!gl) { document.getElementById('err').classList.add('on'); throw new Error('no webgl2'); }

const vs = compile(gl.VERTEX_SHADER, VERT);

// 数据直接编进 shader 源码。
// 为什么不用 uniform 数组 / 浮点纹理：两者在部分渲染器（尤其软件光栅化）上都会被
// 静默裁掉，只剩第一个元素有值——表现就是"只有最底那层发光"。这里布局只在 resize
// 时变，重编一次 program 的代价远小于一条查不出来的玄学 bug。
function fragSource() {
  const n = Math.min(32, bars.length);
  const nl = Math.min(8, layerPos.length);
  const f = v => (Math.round(v * 10) / 10).toFixed(1);
  const bv = [];
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    bv.push('vec4(' + f(b.x) + ',' + f(b.w) + ',' + f(b.top - b.h) + ',' + f(b.top) + ')');
  }
  if (!bv.length) bv.push('vec4(0.0)');
  const lv = [];
  for (let i = 0; i < nl; i++) {
    const p = layerPos[i];
    lv.push('vec4(' + f(PX0) + ',' + f(PW * 0.96) + ',' + f(p.yBottom) + ',' + f(p.height) + ')');
  }
  if (!lv.length) lv.push('vec4(0.0)');
  const decl =
    'const int NB = ' + bv.length + '; ' +
    'const float A_GAIN = ' + (wide ? '0.050' : '0.032') + '; ' +
    'const float R_CAP = ' + (wide ? '110.0' : '76.0') + '; ' +
    'const float BODY_K = ' + (wide ? '0.020' : '0.017') + '; ' +
    'const int NL = ' + lv.length + '; ' +
    'const vec4 BARS[' + bv.length + '] = vec4[' + bv.length + '](' + bv.join(',') + '); ' +
    'const vec4 LAYERS[' + lv.length + '] = vec4[' + lv.length + '](' + lv.join(',') + ');';
  return FRAG
    .replace('__DATA__', decl)
    .replace(/__NB__/g, String(bv.length))
    .replace(/__NL__/g, String(lv.length));
}

function buildProgram() {
  const src = fragSource();
  if (src === fragKey) return;
  fragKey = src;
  const fs = compile(gl.FRAGMENT_SHADER, src);
  const np = gl.createProgram();
  gl.attachShader(np, vs); gl.attachShader(np, fs); gl.linkProgram(np);
  if (!gl.getProgramParameter(np, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(np));
  if (prog) gl.deleteProgram(prog);
  prog = np;
  gl.useProgram(prog);
  aPos = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
  U = {};
  for (const n of ['uRes', 'uSize', 'uTime', 'uEnter', 'uActive']) U[n] = gl.getUniformLocation(prog, n);
}

const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

let active = -1, t0 = performance.now();

function frame(now) {
  const t = (now - t0) / 1000;
  const e = Math.min(1, (now - t0) / 1300);
  const enter = e * e * (3 - 2 * e);

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.uniform2f(U.uRes, canvas.width, canvas.height);
  gl.uniform2f(U.uSize, VW, VH);
  gl.uniform1f(U.uTime, t);
  gl.uniform1f(U.uEnter, enter);

  gl.uniform1i(U.uActive, active);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(frame);
}
layout(); buildProgram();
requestAnimationFrame(frame);

// ---------- 交互：指哪一层，其余退场 ----------
function pick(y) {
  for (let i = 0; i < layerPos.length; i++) {
    const p = layerPos[i];
    if (y <= p.yBottom + 12 && y >= p.yBottom - p.height - 12) return i;
  }
  return -1;
}
function focus(i) {
  if (i === active) return;
  active = i;
  labels.forEach((el, k) => el.classList.toggle('on', k === i));
  if (i >= 0) {
    const l = D.layers[i];
    const total = D.layers.reduce((s, x) => s + x.lines, 0) || 1;
    sheet.querySelector('b').textContent = l.name + ' 层 · ' + l.modules.length + ' 个模块';
    sheet.querySelector('span').textContent =
      l.files + ' 文件 · ' + l.lines.toLocaleString() + ' 行 · 占全仓 ' +
      Math.round(l.lines / total * 100) + '%　最重：' + l.modules[0].label;
    sheet.classList.add('show');
    tip.classList.add('hide');
  } else {
    sheet.classList.remove('show');
    tip.classList.remove('hide');
  }
}
canvas.addEventListener('pointermove', (e) => focus(pick(e.offsetY)));
canvas.addEventListener('pointerdown', (e) => focus(pick(e.offsetY)));
canvas.addEventListener('pointerleave', () => focus(-1));

window.__dbg = () => ({ PX0, PW, PY0, PH, VW, VH, layerPos, n: bars.length, bars: bars.slice(0, 12) });
window.__stageEnter = (v) => { t0 = performance.now() - v * 1300; };
window.__stageReplay = () => { t0 = performance.now(); focus(-1); };

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { window.__err = gl.getShaderInfoLog(s); throw new Error(window.__err); }
  return s;
}
</script>
</body></html>`;
}