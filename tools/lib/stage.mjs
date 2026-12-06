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

  // 空仓库不是错误，是一种状态：没有可画的东西，也要好好画"没有"。
  if (!entities.length) {
    return {
      bars: [],
      headline: '这个仓库里没有可画的模块',
      repo: spec.copy?.repo ?? spec.copy?.title ?? spec.id ?? '',
      kicker: 'REPO STRUCTURE',
      sub: '可能太小，或者只有文档',
      empty: true
    };
  }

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
    repo: spec.copy?.repo ?? spec.copy?.title ?? spec.id ?? '',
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


const MOBILE_RUNTIME = String.raw`

// 渲染炸了不要白屏：留下一束熄灭的光和一句人话
window.onerror=()=>{window.__err=1;};
const D=__DATA__;
const DATA=D.bars.map(b=>[b.label,b.lines,b.files]);
// 画布逻辑宽度锁 390（宽度编码要精确铺满），高度 = 实际可见高度。
// 屏幕矮就把地面抬上来，屏幕高就多给光一些生长空间——不做固定 844 的硬裁。
const W=390;
let VH=844, FLOOR=694, MAXH=372;
const TOTAL=DATA.reduce((s,d)=>s+d[1],0);
const SQ=Math.sqrt(DATA.length?DATA[0][1]:1), hOf=v=>Math.pow(v,0.5)/SQ*MAXH;
function layout(vh){
  VH=vh;
  FLOOR=vh-150;
  MAXH=Math.max(210,Math.min(420,(vh-420)*0.78));
}
const c=document.getElementById('c'),g=c.getContext('2d');
const DPR=Math.min(2,devicePixelRatio||1);
// 铺满容器（cover）：宽高比不一致时裁掉上下多余的留白，绝不出现黑边。
// 构图顶端和底部本来就是空的，裁掉不吃信息。
function fit(){
  // 手机按 390 宽铺满；宽容器里最多放到 430 宽，不无限放大成一堵墙
  const s=Math.min(innerWidth,430)/W;
  c.width=Math.round(innerWidth*DPR);c.height=Math.round(innerHeight*DPR);
  c.style.width=innerWidth+'px';c.style.height=innerHeight+'px';
  // 画布满屏，内容居中在 390 逻辑宽里——宽屏两侧靠背景自然衰减收边，不留硬边
  const ox=(innerWidth-W*s)/2;
  g.setTransform(DPR*s,0,0,DPR*s,DPR*ox,0);
  layout(innerHeight/s);
}
addEventListener('resize',()=>{fit();});
fit();
const BG='#030507';
let t0=performance.now(), active=-1, px=0;
// 生命形态：ok / empty / error，外加一个入场进度。
// 加载态不画转圈——光从地面慢慢长起来，"还没长完"本身就是加载。
let mode=DATA.length?'ok':'empty', ENTER=0;
const ease=x=>x*x*(3-2*x); // smoothstep：中段更有存在感，不像 easeOut 一眨眼就到位

// 宽度按占比分配，最小 4px，剩下的按比例重分
const M=18, INNER=W-M*2;
const shares=DATA.map(d=>d[1]/TOTAL);
const MIN=4;
let widths=shares.map(s=>Math.max(MIN,s*INNER));
let sum=widths.reduce((a,b)=>a+b,0);
widths=widths.map(w=>w*INNER/sum);
const X=[];let acc=M;
for(let i=0;i<widths.length;i++){X.push(acc);acc+=widths[i];}

function sprite(rgb){
  const S=128, off=document.createElement('canvas');off.width=S;off.height=S;
  const x=off.getContext('2d'),img=x.createImageData(S,S);
  for(let j=0;j<S;j++){
    const v=j/(S-1);
    const rise=Math.min(1,v/0.05);
    const fall=(0.55+0.45*Math.pow(v,0.8))*Math.pow(rise,1.5);
    for(let i=0;i<S;i++){
      const u=(i/(S-1))*2-1;
      const a=Math.exp(-Math.pow(u*2.6,2))*fall;
      const k=(j*S+i)*4;
      img.data[k]=rgb[0];img.data[k+1]=rgb[1];img.data[k+2]=rgb[2];
      img.data[k+3]=Math.round(Math.min(1,a)*255);
    }
  }
  x.putImageData(img,0,0);return off;
}
const SP={deep:sprite([18,104,94]),mid:sprite([46,172,154]),lit:sprite([132,238,216]),core:sprite([218,255,250])};
// 椭圆光斑：四周全渐隐，专门用于"漂浮的光"，不会留矩形边
const ORB=(()=>{const S=128,cv2=document.createElement('canvas');cv2.width=S;cv2.height=S;
  const x=cv2.getContext('2d'),img=x.createImageData(S,S);
  for(let j=0;j<S;j++)for(let i=0;i<S;i++){
    const u=(i/(S-1))*2-1,v=(j/(S-1))*2-1;
    const a=Math.exp(-(u*u*3.2+v*v*2.4))-0.036;
    const k=(j*S+i)*4;img.data[k]=218;img.data[k+1]=255;img.data[k+2]=250;
    img.data[k+3]=Math.round(Math.max(0,Math.min(1,a))*255);
  }
  x.putImageData(img,0,0);return cv2;})();

// 尘埃：从地面向上飘，被光柱吸引
const dust=[];for(let i=0;i<46;i++)dust.push({x:Math.random()*W,y:FLOOR-Math.random()*40,r:Math.random()*1.4+.4,sp:.12+Math.random()*.28,ph:Math.random()*6.28});

function seg(i,time){
  const d=DATA[i], w=widths[i], x=X[i];
  // 入场：每段错开从地面长出来，越长越亮
  const grow=ease(Math.max(0,Math.min(1,(ENTER-i*0.05)/0.86)));
  if(grow<=0.002) return;
  const h=Math.max(0.01,hOf(d[1])*grow), top=FLOOR-h, main=i===0;
  const on=active===i, any=active>=0;
  const dim=any&&!on?0.20:1;
  const br=0.92+0.08*Math.sin(time*0.55-i*0.5);
  const boost=on?1.8:1;
  const ww=w*0.86, cx=x+w/2;
  g.save();
  g.globalCompositeOperation='lighter';
  // 底层光晕：让整段有依托
  const halo=[1.5,main?0.10:0.035+0.03*Math.min(1,shares[i]*9)];
  g.globalAlpha=dim*br*halo[1]*boost*grow;
  g.drawImage(SP.deep,cx-ww*halo[0]/2,top,ww*halo[0],h);
  // 细光束：条数 = 文件数（压缩后的），段内亮中间、暗两侧
  // 束数随文件数增长，但压得很低：3 条以内为主，避免变条形码
  const n=Math.max(1,Math.min(4,Math.round(Math.pow(d[2],0.34))));
  for(let k=0;k<n;k++){
    const u=n===1?0.5:(k/(n-1));                 // 0..1
    const prof=0.55+0.45*Math.sin(Math.PI*(0.15+0.7*u));
    const bx=cx+(u-0.5)*ww*0.62;
    const bw=Math.max(ww*0.30,10)*(n===1?1:0.85);
    const ph=Math.sin(time*0.7-i*0.7-k*1.9)*0.5+0.5;
    const al=(main?0.34:0.15+0.10*Math.min(1,shares[i]*9))*prof*(0.80+0.20*ph)*dim*br*boost*grow;
    g.globalAlpha=al;
    g.drawImage(SP.core,bx-bw*1.4,top,bw*2.8,h);
    g.globalAlpha=al*0.85;
    g.drawImage(SP.mid,bx-bw*2.2,top,bw*4.4,h);
  }
  // 内部上升的光：让它活着
  for(let k=0;k<2;k++){
    const p=((time*0.09+i*0.11+k*0.5)%1);
    const y=FLOOR-p*h, bh=Math.max(60,h*0.30);
    g.globalAlpha=dim*br*(main?0.18:0.07)*Math.sin(p*Math.PI)*boost*grow;
    g.drawImage(ORB,cx-ww*0.55,y-bh/2,ww*1.1,bh);
  }
  // 顶沿亮线
  const tg=g.createLinearGradient(cx-ww*0.5,top,cx+ww*0.5,top);
  tg.addColorStop(0,'rgba(225,255,248,0)');
  tg.addColorStop(0.5,'rgba(232,255,251,'+((main?0.9:0.40)*dim*br*grow)+')');
  tg.addColorStop(1,'rgba(225,255,248,0)');
  g.globalAlpha=1;g.fillStyle=tg;
  g.fillRect(cx-ww*0.5,top-(main?1:0.7),ww,main?1.9:1.3);
  g.restore();
}
function frame(now){
  const time=(now-t0)/1000;
  ENTER=window.__lockEnter!=null?window.__lockEnter:Math.min(1,(now-t0)/1100);
  if(window.__err) mode='error';
  g.globalCompositeOperation='source-over';g.globalAlpha=1;
  g.fillStyle=BG;g.fillRect(-W,0,W*3,VH);
  // 背景：上方光源 + 下方地面反光
  let rg=g.createRadialGradient(W*0.5+px*10,-60,10,W*0.5,240,620);
  rg.addColorStop(0,'rgba(18,54,52,0.85)');rg.addColorStop(0.5,'rgba(7,16,18,0.9)');rg.addColorStop(1,'rgba(3,5,7,1)');
  g.fillStyle=rg;g.fillRect(-W,0,W*3,VH);

  // 没有数据、或者渲染失败：不画图，画一束将熄未熄的光
  if(mode!=='ok'){
    g.globalCompositeOperation='lighter';
    for(let k=0;k<9;k++){
      const p=0.5+0.5*Math.sin(time*1.1+k*1.7);
      g.globalAlpha=(0.035+0.055*p)*(1-k*0.07);
      g.drawImage(ORB,W/2-110+(k*27)%220-30,FLOOR-12,130,28);
    }
    g.globalAlpha=1;g.globalCompositeOperation='source-over';
    g.textAlign='center';
    g.font='300 25px "Songti SC","Source Han Serif SC",serif';
    g.fillStyle='rgba(214,242,237,0.90)';
    g.fillText(mode==='empty'?'这里没有光':'光没点着',W/2,VH*0.44);
    g.font='400 12.5px "PingFang SC",system-ui,sans-serif';
    g.fillStyle='rgba(152,198,193,0.55)';
    g.fillText(mode==='empty'?'这个仓库里没有可画的模块':'渲染时出了岔子，刷新一下再试',W/2,VH*0.44+30);
    g.fillText(mode==='empty'?'可能太小，或者只有文档':'数据没读全，不代表仓库有问题',W/2,VH*0.44+52);
    requestAnimationFrame(frame);return;
  }

  // 光带
  for(let i=DATA.length-1;i>=0;i--)seg(i,time);

  // 地面线
  g.globalCompositeOperation='source-over';
  const gl=g.createLinearGradient(0,0,W,0);
  gl.addColorStop(0,'rgba(150,240,225,0)');gl.addColorStop(0.5,'rgba(160,245,230,0.28)');gl.addColorStop(1,'rgba(150,240,225,0)');
  g.fillStyle=gl;g.fillRect(M,FLOOR,W-M*2,1);
  // 每段自己的地面渗光（不用整条矩形，否则像铺了一条地毯）
  g.globalCompositeOperation='lighter';
  for(let i=0;i<DATA.length;i++){
    const cx=X[i]+widths[i]/2;
    g.globalAlpha=(i===0?0.22:0.08)*Math.min(1,shares[i]*10);
    g.drawImage(ORB,cx-widths[i]*0.44,FLOOR-7,widths[i]*0.88,26);
  }
  g.globalAlpha=1;g.globalCompositeOperation='source-over';

  // 尘埃
  g.globalCompositeOperation='lighter';
  for(const d of dust){
    d.y-=d.sp; if(d.y<140){d.y=FLOOR-4;d.x=M+Math.random()*(INNER);}
    const tw=0.5+0.5*Math.sin(time*2+d.ph);
    let near=0;
    for(let i=0;i<DATA.length;i++){ if(d.x>=X[i]&&d.x<=X[i]+widths[i]){ near=1; break; } }
    g.globalAlpha=(near?0.22:0.07)*tw*(active>=0?0.5:1);
    g.fillStyle='rgba(190,255,244,1)';
    g.beginPath();g.arc(d.x,d.y,d.r,0,6.283);g.fill();
  }
  g.globalAlpha=1;

  // 排版
  g.globalCompositeOperation='source-over';
  g.textAlign='left';
  g.font='500 9.5px "Helvetica Neue",system-ui,sans-serif';
  g.fillStyle='rgba(150,225,212,0.55)';
  g.fillText('REPO STRUCTURE',M,46);
  g.font='600 13px "PingFang SC",system-ui,sans-serif';
  g.fillStyle='rgba(225,250,245,0.86)';
  g.fillText(D.repo,M,66);

  const share=Math.round(DATA[0][1]/TOTAL*100*ease(Math.min(1,ENTER*1.15)));
  const pulse=1+0.012*Math.sin(time*0.8);
  g.save();
  g.translate(M,208);
  g.scale(pulse,pulse);
  g.shadowColor='rgba(120,255,232,0.45)';g.shadowBlur=34;
  g.font='300 132px "Songti SC","Source Han Serif SC",serif';
  g.fillStyle='rgba(242,255,252,0.97)';
  g.fillText(share+'%',0,0);
  g.restore();
  g.font='400 15px "PingFang SC",system-ui,sans-serif';
  g.fillStyle='rgba(205,240,234,0.82)';
  // 副标题就是 headline 去掉开头那个百分比（百分比已经用巨号单独喊话了）
  g.fillText(D.headline.replace(/^\d+%\s*/,''),M,242);
  g.font='400 11px "PingFang SC",system-ui,sans-serif';
  g.fillStyle='rgba(150,200,194,0.42)';
  g.fillText(D.sub.split(' · ').filter(x=>!x.includes('光的高度')).join(' · '),M,262);

  // 段内标注：只标够宽的
  g.textAlign='center';
  for(let i=0;i<DATA.length;i++){
    const w=widths[i]; if(w<38) continue;
    const x=X[i]+w/2, h=hOf(DATA[i][1]);
    const on=active===i;
    g.font='400 '+(w>90?10.5:9.5)+'px "PingFang SC",system-ui,sans-serif';
    g.fillStyle=on?'rgba(220,255,248,0.98)':'rgba(175,230,222,'+(w>90?0.55:0.38)+')';
    g.fillText(DATA[i][0],x,FLOOR+22);
  }

  // 交互浮条
  if(active>=0){
    const d=DATA[active];
    const bh=54, by=VH-72;
    g.fillStyle='rgba(8,18,20,0.88)';
    g.beginPath();g.roundRect(M-6,by,W-(M-6)*2,bh,10);g.fill();
    g.strokeStyle='rgba(140,240,222,0.22)';g.lineWidth=1;g.stroke();
    g.textAlign='left';
    g.font='600 15px "PingFang SC",system-ui,sans-serif';
    g.fillStyle='rgba(235,255,251,0.97)';
    g.fillText(d[0],M+8,by+24);
    g.font='400 11.5px "PingFang SC",system-ui,sans-serif';
    g.fillStyle='rgba(160,215,208,0.72)';
    g.fillText(d[2]+' 文件 · '+d[1].toLocaleString()+' 行 · 占 '+Math.round(d[1]/TOTAL*100)+'%',M+8,by+42);
  } else {
    g.textAlign='center';
    g.font='400 10.5px "PingFang SC",system-ui,sans-serif';
    g.fillStyle='rgba(140,195,190,0.32)';
    g.fillText('按住光带看详情',W/2,VH-34);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

function pick(x){
  for(let i=0;i<DATA.length;i++){ if(x>=X[i]&&x<=X[i]+widths[i]) return i; }
  return -1;
}
function touch(e){
  const b=c.getBoundingClientRect();
  const x=(e.touches?e.touches[0].clientX:e.clientX)-b.left;
  px=(x/W-0.5)*2;
  active=(e.touches||e.pointerType==='touch'||e.buttons)?pick(x):-1;
}
c.addEventListener('pointerdown',e=>{active=pick((e.clientX-c.getBoundingClientRect().left));});
c.addEventListener('pointermove',e=>{ if(e.buttons||e.pointerType==='mouse'){ const x=e.clientX-c.getBoundingClientRect().left; px=(x/W-0.5)*2; if(e.pointerType==='mouse') active=pick(x);} });
c.addEventListener('pointerup',e=>{ if(e.pointerType!=='mouse') active=-1; });
// 过场：换数据时不是切一张图，是让光重新长一遍
window.__stageReplay=()=>{t0=performance.now();ENTER=0;active=-1;};
// 调试钩子：锁住入场进度看中间帧（不设就正常播放）
window.__stageEnter=v=>{window.__lockEnter=v;};
c.addEventListener('pointerleave',()=>{active=-1;});

`;

export function buildStageHtml(spec, { profile = 'desktop', width = DESIGN.w, height = DESIGN.h } = {}) {
  const data = readStageData(spec);
  const payload = JSON.stringify(data);

  // 移动端不是桌面图缩一缩。编码维度都换掉了：
  // 桌面用高度 + 横向铺开，手机用宽度（铺满整屏，55% 就是屏幕一半）。
  if (profile === 'mobile' || data.empty) {
    return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#030507">
<title>${esc(data.headline)}</title>
<style>
  html,body{margin:0;background:#030507;height:100%;overflow:hidden}
  body{display:grid;place-items:center}
  .stage{position:fixed;inset:0;display:grid;place-items:center}
  canvas{display:block;touch-action:none}
</style></head>
<body>
<div class="stage"><canvas id="c" role="img" aria-label="${esc(data.headline)}"></canvas></div>
<script>${MOBILE_RUNTIME.replace('__DATA__', payload)}</script>
</body></html>`;
  }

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