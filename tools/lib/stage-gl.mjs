// WebGL2 展台：把"光之地层"从 2D 贴图升级成体积光雾。
//
// 为什么值得单开一条产物线：
// Canvas 2D 画的是"光的照片"——每根柱子是一张已经算好亮度的精灵图，彼此
// 不知道对方存在，所以重叠处会各自叠加、糊成一片，永远做不出"光穿过光"。
// 真正的体积光必须对场景做积分：沿视线步进，每一步问一句"这里有多少介质"，
// 把透射率一路衰减下来。这件事只有着色器做得了。
//
// 三个"图形学上真实"的选择，都是 2D 做不到的：
// 1. 体积积分而不是图层叠加：光柱相互遮挡、相互辉光，符合物理直觉。
// 2. 柱体有深度：远处的柱子更矮、更散、更暗，眼睛会自动读出空间。
// 3. 半分辨率渲染：光本来就是糊的，用 1/2 分辨率渲染再拉伸，肉眼分辨不出，
//    但步进次数够了——这是移动端能跑 24 步/像素的关键。
//
// 零依赖铁律仍然成立：不引 Three.js，不引 GL 框架，着色器全部手写。

const VERT = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2  uRes;      // 画布像素尺寸
uniform vec2  uSize;     // 逻辑尺寸（宽 390，高随视口）
uniform float uFloor;    // 地面 y（逻辑坐标，从顶部量）
uniform float uTime;
uniform float uEnter;    // 0..1 入场进度
uniform int   uCount;
uniform int   uActive;   // 选中的柱序号，-1 表示没有
uniform vec4  uBars[16]; // x, w, h, bright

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

// 某一根柱在深度 z 处、平面点 p 上的介质密度。
// 远处（z 大）的柱子更矮更散更暗——这一点让画面自己长出空间感。
float barDensity(vec2 p, float z){
  float a = 0.0;
  // 深度衰减要比直觉更狠：柱体是"薄"的，光主要来自近处那一层。
  // 衰减太缓的话，24 步积分会把一根柱子在深度上抹成一团雾，柱形就没了。
  float persp = 1.0 - 0.86 * z;
  for (int i = 0; i < 16; i++) {
    if (i >= uCount) break;
    vec4 b = uBars[i];

    float cx = b.x + b.y * 0.5;
    float h  = b.z * (1.0 - 0.10 * z) * uEnter;
    float r  = b.y * (0.16 + 0.09 * z);
    float dx = p.x - cx;
    float dy = uFloor - p.y;          // 从地面往上的高度

    // 竖直方向：地面处收边，顶沿软掉，光柱不是切出来的方块
    float vert = smoothstep(-0.02, 0.03, dy) * (1.0 - smoothstep(h * 0.972, h * 1.004, dy));
    // 横向：主高斯算"雾"，再叠一个窄高斯当"芯"。
    // 只有外层辉光的话，整根柱子是一片匀质的灰，看不出亮度中心。
    float radial = exp(-(dx * dx) / (r * r))
                 + 0.42 * exp(-(dx * dx) / (r * r * 0.34));

    float dim = (uActive >= 0 && i != uActive) ? 0.16 : 1.0;
    float hot = (i == uActive) ? 2.1 : 1.0;

    // 宽度归一：细灯管的总光量本来就该比宽光柱少，否则一排细柱像栅栏
    float mass = clamp(b.y / 130.0, 0.34, 1.15);
    // 靠近地面更浓，越往上越稀——光是从地里涌出来的，不是悬在半空
    float ground = 1.0 - 0.30 * smoothstep(0.0, max(h * 0.55, 1.0), dy);
    a += radial * vert * b.w * persp * dim * hot * mass * ground;

    // 顶沿：光柱在顶端收束成一条亮线。这是 2D 版最抓眼的一笔——
    // 光有了"端面"，柱子才立得住，否则顶端永远是一坨软雾。
    float cap = exp(-pow((dy - h) / max(2.8, h * 0.014), 2.0));
    float capW = exp(-(dx * dx) / (r * r * 0.42));
    a += cap * capW * b.w * 3.4 * persp * dim * hot;
  }
  return a;
}

void main(){
  // 屏幕像素 → 逻辑坐标（y 向下，与 DOM 层同一套数）
  vec2 p = vec2(gl_FragCoord.x / uRes.x, 1.0 - gl_FragCoord.y / uRes.y) * uSize;

  // 沿视线做体积积分。抖动起点，避免 24 步在屏幕上留下条带。
  const int STEPS = 24;
  // 抖动幅度压到三步以内，并且随帧变化：固定的大抖动会在屏幕上留下静态棋盘
  float jitter = hash(gl_FragCoord.xy + fract(uTime) * 137.0) * (0.55 / float(STEPS));
  float acc = 0.0;
  float T = 1.0;                       // 透射率

  for (int s = 0; s < STEPS; s++) {
    float z = (float(s) + jitter) / float(STEPS);
    float d = barDensity(p, z);

    // 浑浊的空气会让光柱本身产生"雾感"：密度场扰动用两层噪声
    // 只要一层低频噪声。高频噪声在半分辨率下会放大成马赛克，屏幕上的"脏"主要来自它。
    // 让噪声沿高度缓慢上移，雾就有了流动感，而不是一块静止的花纹。
    float turb = 0.88 + 0.26 * (noise(p * 0.026 + vec2(0.0, -uTime * 0.34)) - 0.5);
    d *= turb;

    float a = d * 0.036;               // 每步吸收系数：太小像塑料发光，太大直接糊成一片白
    acc += a * T;
    T *= (1.0 - a);
    if (T < 0.02) break;
  }

  // 光落在地上：地面不是一条线，是一片被照亮的区域。
  // 必须并进 acc 走同一条 tone map，否则叠加上去会超过 1 被硬截断成一条白边。
  {
    float d = p.y - uFloor;
    // 地面以下衰减得更慢：光会漫到地面上来，一刀切会在地面处留一道缝
    float sb = mix(16.0, 46.0, step(0.0, d));
    float band = exp(-pow(d / sb, 2.0));
    float spread = 0.0;
    for (int i = 0; i < 16; i++) {
      if (i >= uCount) break;
      vec4 b = uBars[i];
      float cx = b.x + b.y * 0.5;
      float dim = (uActive >= 0 && i != uActive) ? 0.16 : 1.0;
      spread += exp(-pow((p.x - cx) / (b.y * 0.85), 2.0)) * b.w * dim;
    }
    acc += band * spread * 0.30 * uEnter;
  }

  // 色散：稀薄处偏青，浓密处烧成白——介质对不同波长的散射不一样
  float core = smoothstep(0.05, 0.85, acc);
  vec3 col = mix(vec3(0.09, 0.62, 0.55), vec3(0.94, 1.0, 0.97), core) * acc;
  col *= vec3(0.88, 1.0, 0.94);

  // Reinhard 而不是指数压制：exp 会把青绿压成灰蓝，光看起来像蒙了层土
  col = col / (1.0 + col) * 1.62;

  // 抖动，消掉渐变里的色阶
  col += (hash(gl_FragCoord.xy + uTime) - 0.5) * 0.012;

  outColor = vec4(col, 1.0);
}
`;

export function buildStageGlHtml(spec, options = {}) {
  const data = readStageData(spec);
  return html(data, options);
}

// 与 stage.mjs 同一套数据契约，避免两条产物线各算各的
function readStageData(spec) {
  const entities = (spec.semantic?.entities ?? [])
    .filter((item) => Number.isFinite(item.lineCount) && item.lineCount > 0)
    .map((item) => ({
      label: item.label,
      lines: item.lineCount,
      files: item.fileCount ?? 0,
      layer: item.layer ?? '',
    }))
    .sort((a, b) => b.lines - a.lines);

  const total = entities.reduce((sum, item) => sum + item.lines, 0) || 1;
  const top = entities[0];
  const share = top ? Math.round((top.lines / total) * 100) : 0;
  const files = entities.reduce((sum, item) => sum + item.files, 0);

  return {
    bars: entities,
    headline: top
      ? share >= 40
        ? `${share}% 的代码堆在 ${top.label} 一个模块里`
        : `${entities.length} 个模块里，${top.label} 最重（${share}%）`
      : '这个仓库里没有可画的模块',
    repo: spec.copy?.repo ?? spec.copy?.title ?? spec.id ?? '',
    meta: [
      `${files} 文件`,
      `${(total / 1000).toFixed(1)}k 行`,
      `${entities.length} 模块`,
      `${new Set(entities.map((e) => e.layer).filter(Boolean)).size || 1} 层`,
    ].join(' · '),
    share,
  };
}

function html(data, { width = 390 } = {}) {
  const payload = JSON.stringify(data);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#030507">
<title>${data.headline}</title>
<style>
  html,body{margin:0;height:100%;background:#030507;overflow:hidden;
    font-family:"PingFang SC",system-ui,-apple-system,sans-serif;-webkit-font-smoothing:antialiased}
  .stage{position:fixed;inset:0;display:flex;justify-content:center}
  .col{position:relative;width:100%;max-width:${width}px;height:100%}
  canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
  .hud,.labels,.tip,.sheet{position:absolute}
  .hud{left:18px;right:18px;top:0;pointer-events:none}
  .kicker{margin-top:44px;font-size:9.5px;letter-spacing:.14em;color:rgba(150,225,212,.55)}
  .repo{margin-top:6px;font-size:13px;font-weight:600;color:rgba(225,250,245,.88)}
  .big{margin-top:52px;font-family:"Songti SC","Source Han Serif SC",serif;font-size:132px;
    line-height:.92;font-weight:300;color:rgba(242,255,252,.97);
    text-shadow:0 0 34px rgba(120,255,232,.42)}
  .lede{margin-top:14px;font-size:15px;color:rgba(205,240,234,.84)}
  .meta{margin-top:7px;font-size:11px;color:rgba(150,200,194,.44)}
  .labels{left:0;right:0;bottom:76px;height:22px;pointer-events:none}
  .lb{position:absolute;transform:translateX(-50%);font-size:9.5px;color:rgba(175,230,222,.42);
    white-space:nowrap;transition:color .18s}
  .lb.on{color:rgba(226,255,250,.98)}
  .tip{left:0;right:0;bottom:22px;text-align:center;font-size:10.5px;color:rgba(140,195,190,.34);
    transition:opacity .2s}
  .tip.hide{opacity:0}
  .sheet{left:12px;right:12px;bottom:16px;padding:12px 14px;border-radius:10px;
    background:rgba(8,18,20,.86);border:1px solid rgba(140,240,222,.20);
    backdrop-filter:blur(8px);opacity:0;transform:translateY(8px);transition:opacity .2s,transform .2s}
  .sheet.show{opacity:1;transform:none}
  .sheet b{display:block;font-size:15px;font-weight:600;color:rgba(235,255,251,.97)}
  .sheet span{display:block;margin-top:4px;font-size:11.5px;color:rgba(160,215,208,.72)}
  .err{position:absolute;inset:0;display:none;place-items:center;text-align:center;color:#cfe}
  .err.on{display:grid}
</style></head>
<body>
<div class="stage"><div class="col">
  <canvas id="gl"></canvas>
  <div class="hud">
    <div class="kicker">REPO STRUCTURE</div>
    <div class="repo"></div>
    <div class="big"></div>
    <div class="lede"></div>
    <div class="meta"></div>
  </div>
  <div class="labels" id="labels"></div>
  <div class="tip" id="tip">按住光带看详情</div>
  <div class="sheet" id="sheet"><b></b><span></span></div>
  <div class="err" id="err"><div><div style="font-size:25px;font-family:'Songti SC',serif">光没点着</div>
  <div id="errmsg" style="margin-top:10px;font-size:11px;opacity:.6;max-width:80vw;word-break:break-all">这个浏览器没有 WebGL2</div></div></div>
</div></div>
<script type="module">
// 出错就写在脸上：宁可露出一行丑字，也不要一块神秘的黑屏
window.onerror = (m) => {
  const e = document.getElementById('err');
  e.classList.add('on');
  document.getElementById('errmsg').textContent = String(m).slice(0, 140);
};
// 着色器源码随 HTML 一起打进产物——产物必须是自包含的单个文件
const VERT = ${JSON.stringify(VERT)};
const FRAG = ${JSON.stringify(FRAG)};

const D = ${payload};

// ---------- 布局：与 2D 版同一套编码，宽度 = 行数占比 ----------
const TOTAL = D.bars.reduce((s, b) => s + b.lines, 0) || 1;
const M = 18, INNER = ${width} - M * 2;
const shares = D.bars.map(b => b.lines / TOTAL);
let widths = shares.map(s => Math.max(4, s * INNER));
const sum = widths.reduce((a, b) => a + b, 0);
widths = widths.map(w => w * INNER / sum);

const X = [];
let acc = 0;
for (const w of widths) { X.push(M + acc); acc += w; }

// ---------- 文字层 ----------
document.querySelector('.repo').textContent = D.repo;
document.querySelector('.big').textContent = D.share + '%';
document.querySelector('.lede').textContent = D.headline.replace(/^\\d+%\\s*/, '');
document.querySelector('.meta').textContent = D.meta;

const labels = document.getElementById('labels');
const tip = document.getElementById('tip');
const sheet = document.getElementById('sheet');
const nodes = [];
const col = document.querySelector('.col');

// 只给够宽的段标名字，窄的挤在一起没意义
D.bars.forEach((b, i) => {
  const w = widths[i];
  if (w < 38) { nodes.push(null); return; }
  const el = document.createElement('div');
  el.className = 'lb';
  el.textContent = b.label;
  el.style.left = (X[i] + w / 2) + 'px';
  labels.appendChild(el);
  nodes.push(el);
});

// ---------- WebGL ----------
const canvas = document.getElementById('gl');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
if (!gl) { document.getElementById('err').classList.add('on'); throw new Error('no webgl2'); }

const vs = compile(gl.VERTEX_SHADER, VERT);
const fs = compile(gl.FRAGMENT_SHADER, FRAG);
const prog = gl.createProgram();
gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
gl.useProgram(prog);

const buf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, buf);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const aPos = gl.getAttribLocation(prog, 'aPos');
gl.enableVertexAttribArray(aPos);
gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

const U = {};
// 数组 uniform 必须用 uBars[0] 取位置，只写 'uBars' 会静默返回 null，
// 然后 uniform4fv 什么都不做——画面全黑且没有任何报错。
for (const n of ['uRes', 'uSize', 'uFloor', 'uTime', 'uEnter', 'uCount', 'uActive']) {
  U[n] = gl.getUniformLocation(prog, n);
}
U.uBars = gl.getUniformLocation(prog, 'uBars[0]');

let VH = 780, FLOOR = 640, active = -1, t0 = performance.now();
const bars = new Float32Array(16 * 4);

function layout() {
  const r = col.getBoundingClientRect();
  VH = r.height;
  FLOOR = VH - 100;
  // 半分辨率：光本来就是糊的，1/2 拉伸肉眼无差，换来 4 倍步进预算
  const s = Math.min(440, r.width) / r.width;
  canvas.width = Math.max(1, Math.round(r.width * s * 0.62));
  canvas.height = Math.max(1, Math.round(r.height * s * 0.62));
  gl.viewport(0, 0, canvas.width, canvas.height);
}
layout();
addEventListener('resize', layout);

function frame(now) {
  const t = (now - t0) / 1000;
  const enter = Math.min(1, (now - t0) / 1200);
  layout_if_needed();

  const SQ = Math.sqrt(Math.max(1, D.bars[0]?.lines ?? 1));
  const MAXH = Math.min(430, Math.max(200, (VH - 400) * 0.82));

  for (let i = 0; i < 16; i++) {
    if (i < D.bars.length) {
      const b = D.bars[i];
      const h = Math.pow(b.lines, 0.5) / SQ * MAXH;
      bars[i * 4] = X[i];
      bars[i * 4 + 1] = widths[i];
      bars[i * 4 + 2] = h;
      bars[i * 4 + 3] = i === 0 ? 1.35 : 0.42 + 0.34 * Math.min(1, shares[i] * 9);
    } else {
      bars[i * 4 + 3] = 0;
    }
  }

  gl.uniform2f(U.uRes, canvas.width, canvas.height);
  gl.uniform2f(U.uSize, col.getBoundingClientRect().width, VH);
  gl.uniform1f(U.uFloor, FLOOR);
  gl.uniform1f(U.uTime, t);
  gl.uniform1f(U.uEnter, enter * enter * (3 - 2 * enter));
  gl.uniform1i(U.uCount, D.bars.length);
  gl.uniform1i(U.uActive, active);
  gl.uniform4fv(U.uBars, bars);

  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(frame);
}

let lastW = 0, lastH = 0;
function layout_if_needed() {
  const r = col.getBoundingClientRect();
  if (Math.abs(r.width - lastW) > 1 || Math.abs(r.height - lastH) > 1) {
    lastW = r.width; lastH = r.height; layout();
  }
}

requestAnimationFrame(frame);

// ---------- 交互：手指/光标指向哪一根，其余退场 ----------
function pick(x) {
  for (let i = 0; i < D.bars.length; i++) {
    if (x >= X[i] && x <= X[i] + widths[i]) return i;
  }
  return -1;
}
function focus(i) {
  if (i === active) return;
  active = i;
  nodes.forEach((el, k) => el && el.classList.toggle('on', k === i));
  if (i >= 0) {
    const b = D.bars[i];
    sheet.querySelector('b').textContent = b.label;
    sheet.querySelector('span').textContent =
      b.files + ' 文件 · ' + b.lines.toLocaleString() + ' 行 · 占 ' +
      Math.round(b.lines / TOTAL * 100) + '%';
    sheet.classList.add('show');
    tip.classList.add('hide');
  } else {
    sheet.classList.remove('show');
    tip.classList.remove('hide');
  }
}
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse' && e.buttons === 0) { focus(pick(e.clientX)); return; }
  focus(pick(e.clientX));
});
canvas.addEventListener('pointerdown', (e) => focus(pick(e.clientX)));
canvas.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') focus(-1); });
canvas.addEventListener('pointerleave', () => focus(-1));

// 调试钩子：锁入场进度看中间帧
window.__stageEnter = (v) => { t0 = performance.now() - v * 1200; };
window.__stageReplay = () => { t0 = performance.now(); focus(-1); };

function compile(type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
</script>
</body></html>`;
}