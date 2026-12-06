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
  // 源码定位表：每个实体挂着自己的 locator（在 repomap.json 里的行号区间与摘录）。
  // 剖面上点开一个模块时要能把"这句话从哪来的"直接摆出来，不然就只剩一张好看的图。
  const locById = new Map();
  for (const src of spec.sources ?? []) {
    for (const loc of src.locators ?? []) {
      locById.set(loc.id, {
        uri: src.uri ?? '',
        title: src.title ?? '',
        lineStart: loc.lineStart,
        lineEnd: loc.lineEnd,
        excerpt: loc.excerpt ?? '',
      });
    }
  }
  const rels = spec.semantic?.relations ?? [];
  const labelOf = new Map((spec.semantic?.entities ?? []).map((e) => [e.id, e.label]));

  const entities = (spec.semantic?.entities ?? [])
    .filter((item) => Number.isFinite(item.lineCount) && item.lineCount > 0)
    .map((item) => ({
      id: item.id,
      label: item.label,
      lines: item.lineCount,
      files: item.fileCount ?? 0,
      layer: item.layer || 'other',
      summary: item.summary ?? '',
      loc: (item.sourceRefs ?? []).map((r) => locById.get(r)).find(Boolean) ?? null,
      out: rels.filter((r) => r.from === item.id).map((r) => ({ id: r.to, label: labelOf.get(r.to) ?? r.to, kind: r.label ?? '' })),
      inn: rels.filter((r) => r.to === item.id).map((r) => ({ id: r.from, label: labelOf.get(r.from) ?? r.from, kind: r.label ?? '' })),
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
  /* .bands 不给 inset 的话宽度是 0，里面用 right 定位的层名会跑到屏幕外；
     同时它要 pointer-events:none，否则层名会挡掉 canvas 的悬停 */
  .bands{inset:0;pointer-events:none}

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
  .lb.side{transform:translateY(-50%);margin-left:0;padding:0;background:none;
    text-shadow:none;font-size:11px;letter-spacing:.06em;color:rgba(176,232,228,.72)}
  .lb.side.on{color:rgba(236,255,252,.99)}
  .lb.corner{transform:none;margin-left:0;margin-right:0;padding:0;background:none;
    text-shadow:none;font-size:9.5px;letter-spacing:.06em;text-align:right;
    color:rgba(150,214,210,.60)}
  .lb.corner.on{color:rgba(232,255,250,.96)}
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
  .sheet em{font-style:normal;display:inline-block;color:rgba(200,246,242,.86);
    padding:1px 0 1px 9px;border-left:2px solid rgba(110,236,216,.30)}
  .sheet code{display:inline-block;margin:2px 0 3px;padding:2px 7px;border-radius:4px;
    background:rgba(120,240,220,.09);border:1px solid rgba(120,240,220,.14);
    color:rgba(178,252,240,.88);font-size:10.5px;font-family:ui-monospace,Menlo,monospace}
  .sheet small{color:rgba(146,196,200,.42);font-size:10px}
  .sheet .jump{display:inline-block;margin:3px 5px 0 0;padding:2px 9px;border-radius:5px;
    border:1px solid rgba(120,240,220,.26);background:rgba(120,240,220,.07);cursor:pointer;
    color:rgba(196,252,246,.94);font:inherit;font-size:11px;line-height:1.5;
    transition:background .15s,border-color .15s}
  .sheet .jump:hover{background:rgba(120,240,220,.20);border-color:rgba(120,240,220,.55)}
  .sheet .back{display:inline-block;width:19px;height:19px;margin-right:7px;padding:0;
    border-radius:5px;border:1px solid rgba(120,240,220,.26);background:rgba(120,240,220,.07);
    color:rgba(196,252,246,.9);cursor:pointer;font:inherit;font-size:12px;line-height:17px;
    text-align:center;vertical-align:2px}
  .sheet .back:hover{background:rgba(120,240,220,.20)}
  .col.wide .sheet{left:auto;right:calc(4% + 6px);width:34%;bottom:8%}
  /* 窄屏的卡片是贴着底边的，内容多就会盖住刚点的那一格；压紧一行行，让它矮下去 */
  .col.narrow .sheet{bottom:12px;padding:10px 12px}
  .col.narrow .sheet b{font-size:13.5px}
  .col.narrow .sheet span{font-size:11px;line-height:1.5;margin-top:3px}
  .col.narrow .sheet code{font-size:10px;padding:1px 6px;margin:1px 0 2px}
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
  col.classList.toggle('narrow', !wide);

  if (wide) {
    // 左边一列放层名，图从 13% 起、到 63% 止，右侧 34% 是文字栏。
    // 图改成实体方块之后不能再让光雾"糊过去"，必须硬留出边界。
    PX0 = W * 0.125; PW = W * 0.47;
    PY0 = VH * 0.22; PH = VH * 0.72;
  } else {
    // 手机上文字吃掉上半，剖面留在下半——顶部那块是结论，不能省
    PX0 = W * 0.045; PW = W * 0.91;
    PY0 = VH * 0.40; PH = VH * 0.54;
  }

  computeBands();
  placeLabels();
  setType();

  tip.style.bottom = Math.round(VH * 0.022) + 'px';
  resizeCanvas();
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
        id: m.id,
        label: m.label,
        lines: m.lines,
        files: m.files,
        share: m.lines / inner,
        summary: m.summary || '',
        loc: m.loc || null,
        out: m.out || [],
        inn: m.inn || [],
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
    if (wide) {
      el.classList.add('side');
      el.style.left = '12px';
      el.style.top = (p.yBottom - p.height * 0.5) + 'px';
    } else {
      // 窄屏没有左边距可用，层名压到层条里会和模块名撞在同一个左上角，
      // 所以贴右上角放：右下角那一片永远是空的。
      el.classList.add('corner');
      el.style.right = (VW - (PX0 + PW * 0.96) + 10) + 'px';
      el.style.top = (p.yBottom - 15) + 'px';
    }
    bandsEl.appendChild(el);
    labels.push(el);
  });
}

// ---------- 绘制：切片 ----------
// 以前这里是体积光（raymarch 一层雾）。好看，但读者读不出"这是几层、每层里谁占得多"——
// 一团发亮的雾，人只能猜。剖面首先要能读，光只是让它不呆板。
// 现在改成：层是带边框的实体条，层内按模块切成格，格宽就是占比，一块是一块。
const canvas = document.getElementById('gl');
const ctx = canvas.getContext('2d');
if (!ctx) { document.getElementById('err').classList.add('on'); throw new Error('no 2d'); }
let dpr = 1;

function resizeCanvas() {
  const r = col.getBoundingClientRect();
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(r.width * dpr));
  canvas.height = Math.max(1, Math.round(r.height * dpr));
}

function rr(x, y, w, h, rad) {
  const k = Math.min(rad, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.lineTo(x + w - k, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + k);
  ctx.lineTo(x + w, y + h - k);
  ctx.quadraticCurveTo(x + w, y + h, x + w - k, y + h);
  ctx.lineTo(x + k, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - k);
  ctx.lineTo(x, y + k);
  ctx.quadraticCurveTo(x, y, x + k, y);
  ctx.closePath();
}

let active = -1, sel = null, hoverBar = null, t0 = performance.now();

function draw(now) {
  const t = (now - t0) / 1000;
  const e = Math.min(1, Math.max(0, (now - t0) / 1400));
  const enter = e * e * (3 - 2 * e);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#030507';
  ctx.fillRect(0, 0, VW, VH);

  const total = D.layers.reduce(function (s, x) { return s + x.lines; }, 0) || 1;
  const X0 = PX0, WW = PW * 0.96;

  if (!D.layers.length) {
    ctx.fillStyle = 'rgba(150,206,210,0.55)';
    ctx.font = '400 13px "PingFang SC",system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('这个仓库里没有可画的模块', VW * 0.5, VH * 0.58);
    ctx.font = '400 11px "PingFang SC",system-ui,sans-serif';
    ctx.fillStyle = 'rgba(150,206,210,0.35)';
    ctx.fillText('索引可能没跑完，或者仓库里只有空文件', VW * 0.5, VH * 0.58 + 22);
    ctx.textAlign = 'left';
    requestAnimationFrame(draw);
    return;
  }

  D.layers.forEach(function (L, i) {
    const p = layerPos[i];
    if (!p) return;
    // 每层错开 90ms 起，从上往下依次长出来
    const lt = Math.max(0, Math.min(1, (enter * 1.4 - i * 0.09) / 0.55));
    if (lt <= 0) return;
    const eased = lt * lt * (3 - 2 * lt);

    // 选中某个模块时，等同于把那一层点亮，其余层退到后面
    const on = active === i || (sel !== null && sel.lay === i);
    const dim = ((active >= 0 || sel !== null) && !on) ? 0.20 : 1.0;
    const yb = p.yBottom;
    const hh = Math.max(2, p.height * eased);
    const cy = yb - hh;

    ctx.save();
    ctx.globalAlpha = dim;

    // 层容器：暗底 + 一圈细边，让它是一个"实体"。
    // 只在外圈挂一层光晕，内部不铺雾——一铺雾就又回到"看不清"。
    ctx.shadowColor = on ? 'rgba(96,255,232,0.55)' : 'rgba(56,196,182,0.30)';
    ctx.shadowBlur = on ? 18 : 11;
    rr(X0, cy, WW, hh, 5);
    ctx.fillStyle = on ? 'rgba(11,40,37,0.94)' : 'rgba(6,22,21,0.94)';
    ctx.fill();
    ctx.shadowBlur = 0;
    // 下沿压一道暗影、上沿提一道亮边：板与板叠起来才会有厚度，
    // 否则五条一样平的框看上去就是五个输入框。
    const sh = ctx.createLinearGradient(0, yb - 1, 0, yb + 9);
    sh.addColorStop(0, 'rgba(0,0,0,0.55)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sh;
    ctx.fillRect(X0 + 4, yb + 0.5, WW - 8, 9);

    ctx.lineWidth = 1;
    ctx.strokeStyle = on ? 'rgba(168,255,242,0.62)' : 'rgba(96,206,196,0.26)';
    rr(X0 + 0.5, cy + 0.5, WW - 1, hh - 1, 5);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(214,255,248,0.22)';
    ctx.beginPath();
    ctx.moveTo(X0 + 6, cy + 0.6);
    ctx.lineTo(X0 + WW - 6, cy + 0.6);
    ctx.stroke();

    // 层内的模块格
    const pad = 4;
    const innerW = WW - pad * 2;
    const bh = hh - pad * 2;
    if (bh > 3 && lt >= 1) {
      let ax = X0 + pad;
      for (let k = 0; k < bars.length; k++) {
        const b = bars[k];
        if (b.lay !== i) continue;
        const bw = Math.max(3, b.share * innerW - 2.5);
        if (ax + bw > X0 + WW - pad) break;

        // 格内从下往上渐亮：像光从底部打上来，但不是一团雾
        const g = ctx.createLinearGradient(0, cy + pad + bh, 0, cy + pad);
        // 对比要拉开，但亮度要先跟"这层有多厚"挂钩：只看层内占比的话，
        // docs 那层只有一个模块、占比 100%，会把最薄的一层点成全场最亮，
        // 视线全被吸到顶上去了。厚度用 0.9 次方压，薄层才沉得下去。
        const lw = Math.pow(Math.max(0.02, L.lines / total), 0.9);
        const st = (0.20 + 0.60 * Math.pow(Math.min(1, b.share * 1.9), 0.85)) * (0.34 + 1.10 * lw);
        g.addColorStop(0, 'rgba(' + Math.round(22 + 34 * st) + ',' + Math.round(96 + 92 * st) + ',' + Math.round(86 + 66 * st) + ',' + (0.58 * st + 0.10).toFixed(3) + ')');
        g.addColorStop(0.46, 'rgba(' + Math.round(16 + 16 * st) + ',' + Math.round(70 + 46 * st) + ',' + Math.round(64 + 34 * st) + ',' + (0.42 * st + 0.07).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(8,38,36,' + (0.24 * st + 0.05).toFixed(3) + ')');
        // 命中测试要用绘制时的真实矩形，不能用 b.w / b.h——
        // 那两个是布局阶段的值，格子在画的时候是撑满层高的。
        b.rx = ax; b.ry = cy + pad; b.rw = bw; b.rh = bh;
        const isSel = sel && sel.lay === i && sel.label === b.label;
        b.sel = !!isSel;

        rr(ax, cy + pad, bw, bh, 2.5);
        ctx.fillStyle = g;
        ctx.fill();
        if (isSel) {
          ctx.fillStyle = 'rgba(190,255,244,0.16)';
          rr(ax, cy + pad, bw, bh, 2.5);
          ctx.fill();
        }

        if (bw >= 8) {
          ctx.lineWidth = 1;
          ctx.strokeStyle = (on || b.sel)
            ? 'rgba(' + (b.sel ? '236,255,252' : '196,255,246') + ',' + (b.sel ? 0.92 : (0.34 + 0.20 * st)).toFixed(3) + ')'
            : 'rgba(122,232,216,' + (0.16 + 0.16 * st).toFixed(3) + ')';
          rr(ax + 0.5, cy + pad + 0.5, bw - 1, bh - 1, 2.5);
          ctx.stroke();

          // 顶面一道亮线：这是"这一格有多满"的读数口
          ctx.fillStyle = 'rgba(214,255,250,' + (0.14 + 0.40 * st).toFixed(3) + ')';
          ctx.fillRect(ax + 2, cy + pad + 0.6, Math.max(1, bw - 4), 1.1);
        }

        // 够宽才写名字，挤不进去就不写——宁可少字，不要叠字
        const nm = b.label.length > 12 ? b.label.slice(0, 11) + '…' : b.label;
        if (bw > 42 && bh > 16) {
          const big = bw > 150 && bh > 76;
          ctx.textBaseline = 'top';
          if (big) {
            // 大格里不摆一行小字：那会让大块看起来是空的。给一个能直接读的版式
            ctx.fillStyle = 'rgba(232,255,252,' + (on ? 0.96 : 0.80).toFixed(2) + ')';
            ctx.font = '600 19px "PingFang SC",system-ui,sans-serif';
            ctx.fillText(nm, ax + 10, cy + pad + 10);
            ctx.fillStyle = 'rgba(160,224,220,' + (on ? 0.72 : 0.50).toFixed(2) + ')';
            ctx.font = '400 11px ui-monospace,Menlo,monospace';
            ctx.fillText(b.files + ' 文件 · ' + Math.round(b.share * 100) + '% 行', ax + 10, cy + pad + 35);
          } else {
            ctx.fillStyle = 'rgba(226,255,251,' + (on ? 0.92 : 0.62).toFixed(2) + ')';
            ctx.font = '500 11px "PingFang SC",system-ui,sans-serif';
            ctx.fillText(nm, ax + 5, cy + pad + 6);
            if (bh > 32) {
              ctx.fillStyle = 'rgba(150,214,210,' + (on ? 0.60 : 0.34).toFixed(2) + ')';
              ctx.font = '400 9.5px ui-monospace,Menlo,monospace';
              ctx.fillText(b.files + ' 文件', ax + 5, cy + pad + 21);
            }
          }
        }
        ax += bw + 2.5;
      }
    }
    ctx.restore();
  });

  // 连线：视线落在哪一格，就把那一格和它连着的格子用一条光连起来。
  // 依赖关系本来就存在图里，只是以前没画出来——读者只能靠卡片里的文字去脑补。
  const hub = sel || hoverBar;
  if (hub && hub.rw != null) {
    const ends = (hub.out || []).concat(hub.inn || []);
    for (let q = 0; q < ends.length; q++) {
      const t2 = bars.filter(function (x) { return x.id === ends[q].id; })[0];
      if (!t2 || t2.rw == null || t2 === hub) continue;
      const down = t2.ry > hub.ry;
      const ax = hub.rx + hub.rw * 0.5, ay = down ? hub.ry + hub.rh : hub.ry;
      const bx = t2.rx + t2.rw * 0.5, by = down ? t2.ry : t2.ry + t2.rh;
      const my = (ay + by) * 0.5;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.bezierCurveTo(ax, my, bx, my, bx, by);
      const lg = ctx.createLinearGradient(ax, ay, bx, by);
      lg.addColorStop(0, 'rgba(160,252,240,0.42)');
      lg.addColorStop(0.55, 'rgba(120,236,222,0.20)');
      lg.addColorStop(1, 'rgba(120,236,222,0.07)');
      ctx.strokeStyle = lg;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // 两端各留一个节点，让线看起来是"接上"的，而不是飘过去的
      for (let nd = 0; nd < 2; nd++) {
        const nx = nd ? bx : ax, ny = nd ? by : ay;
        const nr = nd ? 3 : 3.6;
        const ng = ctx.createRadialGradient(nx, ny, 0, nx, ny, nr);
        ng.addColorStop(0, 'rgba(200,255,248,' + (nd ? '0.26' : '0.55') + ')');
        ng.addColorStop(1, 'rgba(120,240,220,0)');
        ctx.fillStyle = ng;
        ctx.beginPath();
        ctx.arc(nx, ny, nr, 0, Math.PI * 2);
        ctx.fill();
      }
      // 一个光点从当前格往对面漂，走到头就重来
      const k = ((t * 0.55) + q * 0.31) % 1;
      const u = 1 - k;
      const px = u * u * u * ax + 3 * u * u * k * ax + 3 * u * k * k * bx + k * k * k * bx;
      const py = u * u * u * ay + 3 * u * u * k * my + 3 * u * k * k * my + k * k * k * by;
      const gl = ctx.createRadialGradient(px, py, 0, px, py, 6);
      gl.addColorStop(0, 'rgba(225,255,250,0.98)');
      gl.addColorStop(0.35, 'rgba(160,252,240,0.55)');
      gl.addColorStop(1, 'rgba(120,240,220,0)');
      ctx.fillStyle = gl;
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.fill();
      // 尾巴：沿着路径往回退一小段，做成一短条拖影
      const k2 = Math.max(0, k - 0.09);
      const u2 = 1 - k2;
      const qx = u2 * u2 * u2 * ax + 3 * u2 * u2 * k2 * ax + 3 * u2 * k2 * k2 * bx + k2 * k2 * k2 * bx;
      const qy = u2 * u2 * u2 * ay + 3 * u2 * u2 * k2 * my + 3 * u2 * k2 * k2 * my + k2 * k2 * k2 * by;
      const tg = ctx.createLinearGradient(qx, qy, px, py);
      tg.addColorStop(0, 'rgba(150,250,238,0)');
      tg.addColorStop(1, 'rgba(190,255,246,0.42)');
      ctx.strokeStyle = tg;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(qx, qy);
      ctx.lineTo(px, py);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 一道极淡的扫描光，从左往右走一遍再回来
  const cyc = (t * 0.11) % 2;
  const prog = cyc < 1 ? cyc : 2 - cyc;
  const sx = PX0 - PW * 0.2 + prog * (PW * 1.4);
  const sg = ctx.createLinearGradient(sx - PW * 0.16, 0, sx + PW * 0.16, 0);
  sg.addColorStop(0, 'rgba(120,255,232,0)');
  sg.addColorStop(0.5, 'rgba(150,255,238,0.16)');
  sg.addColorStop(1, 'rgba(120,255,232,0)');
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = sg;
  ctx.fillRect(PX0, PY0 - 8, PW, PH + 16);
  ctx.restore();

  // 跳转落点：一圈往外散的光，告诉眼睛刚才那一格在哪
  if (pulseBox && pulseBox.rw != null) {
    const dt = performance.now() - pulseAt;
    if (dt < 900) {
      const k = dt / 900;
      const g = 6 + 24 * k;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = 'rgba(160,255,242,' + (0.62 * (1 - k) * (1 - k)).toFixed(3) + ')';
      ctx.lineWidth = 2.2 - 1.2 * k;
      ctx.beginPath();
      rr(pulseBox.rx - g, pulseBox.ry - g, pulseBox.rw + g * 2, pulseBox.rh + g * 2, 5 + g * 0.35);
      ctx.stroke();
      ctx.restore();
    } else { pulseBox = null; }
  }

  requestAnimationFrame(draw);
}

layout();
requestAnimationFrame(draw);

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
  if (i >= 0) sel = null;
  labels.forEach(function (el, k) { el.classList.toggle('on', k === i); });
  if (i >= 0) {
    const l = D.layers[i];
    const total = D.layers.reduce(function (s, x) { return s + x.lines; }, 0) || 1;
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
// 命中测试：先看落点是不是某一格，不是再退回"整层"
function pickBar(x, y) {
  for (let k = 0; k < bars.length; k++) {
    const b = bars[k];
    if (b.rw == null) continue;
    if (x >= b.rx && x <= b.rx + b.rw && y >= b.ry && y <= b.ry + b.rh) return b;
  }
  return null;
}

// 点开一格：把这一格是什么、多大、从哪来、连着谁，一次说清。
// 这是"能点开核对的答案"在这张图上的落点——只有形状、没有出处，就还是装饰。
function showModule(b) {
  const L = D.layers[b.lay];
  sheet.querySelector('b').textContent = b.label + ' · ' + L.name + ' 层';
  const rows = [];
  rows.push(esc(b.files + ' 文件 · ' + b.lines.toLocaleString() + ' 行 · 占本层 ' + Math.round(b.share * 100) + '%'));
  if (b.summary) rows.push('<em>' + esc(b.summary) + '</em>');
  if (b.loc) {
    rows.push('源码 ' + esc(b.loc.uri) + ' 第 ' + b.loc.lineStart + '–' + b.loc.lineEnd + ' 行');
    if (b.loc.excerpt) rows.push('<code>' + esc(b.loc.excerpt) + '</code>');
  }
  // 连线的两端都做成能点的：看见关系，就能顺着关系走到对面去
  if (b.out && b.out.length) rows.push('依赖　' + links(b.out));
  if (b.inn && b.inn.length) rows.push('被依赖　' + links(b.inn));
  rows.push('<small>' + (trail.length ? '点名字继续走，或按上面返回' : '再点一次取消') + '</small>');
  sheet.querySelector('span').innerHTML = rows.join('<br>');
  const head = sheet.querySelector('b');
  head.innerHTML = (trail.length ? '<button class="back">←</button>' : '') + esc(b.label + ' · ' + L.name + ' 层');
  sheet.classList.add('show');
  tip.classList.add('hide');
}

function links(list) {
  return list.map(function (x) {
    return '<button class="jump" data-id="' + esc(x.id) + '">' + esc(x.label) + '</button>';
  }).join('');
}

// 顺着依赖走。走过的路记在 trail 里，能一步步退回去。
const trail = [];
let pulseBox = null, pulseAt = 0;

function jumpTo(id) {
  const t = bars.filter(function (x) { return x.id === id; })[0];
  if (!t) return;
  if (sel && sel !== t) trail.push(sel);
  sel = t;
  showModule(t);
  pulseBox = t; pulseAt = performance.now();
}

function back() {
  const p = trail.pop();
  if (!p) return;
  sel = p;
  showModule(p);
  pulseBox = p; pulseAt = performance.now();
}

sheet.addEventListener('click', function (e) {
  const el = e.target;
  if (el.closest('.jump')) { jumpTo(el.closest('.jump').getAttribute('data-id')); return; }
  if (el.closest('.back')) { back(); return; }
});

function selectBar(b) {
  const same = sel && sel.lay === b.lay && sel.label === b.label;
  sel = same ? null : b;
  if (!sel) trail.length = 0;
  if (sel) { showModule(sel); return; }
  sheet.classList.remove('show');
  tip.classList.remove('hide');
  if (active >= 0) focus(active);
}

canvas.addEventListener('pointermove', function (e) {
  hoverBar = pickBar(e.offsetX, e.offsetY);
  if (e.pointerType === 'mouse' && !sel) focus(pick(e.offsetY));
  canvas.style.cursor = (hoverBar || sel) ? 'pointer' : 'default';
});
canvas.addEventListener('pointerdown', function (e) {
  const b = pickBar(e.offsetX, e.offsetY);
  if (b) { selectBar(b); return; }
  sel = null; trail.length = 0;
  focus(pick(e.offsetY));
});
canvas.addEventListener('pointerleave', function () { hoverBar = null; if (!sel) focus(-1); });

window.__dbg = function () { return { PX0: PX0, PW: PW, PY0: PY0, PH: PH, VW: VW, VH: VH, layerPos: layerPos, n: bars.length, bars: bars.slice(0, 12) }; };
window.__stageEnter = function (v) { t0 = performance.now() - v * 1400; };
window.__stageReplay = function () { t0 = performance.now(); focus(-1); };

</script>
</body></html>`;
}