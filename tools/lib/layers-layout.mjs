/**
 * layers 布局器：把仓库的模块分层、体量与依赖画成一张可回指的图。
 *
 * 和 sequence / state 不一样，这里的骨架不是"时间顺序"，而是"层"：
 * 每一层是一条横带，模块是带内的方块，依赖是从下层往上层的正交折线。
 * 布局全部由数据算出，同 spec 同 seed 出同一张图。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { canvas, esc, layout, palette, paper, typeBlock } from './ink.mjs';

const layers = ['paper', 'grid', 'env', 'subject', 'prop', 'type', 'texture'];
const sha1 = value => createHash('sha1').update(value).digest('hex');
const num = value => Number(value.toFixed(2));

const MARGIN = { left: 40, right: 40, top: 28 };
const HEADER_H = 92;
const BAND_GAP = 14;
const CARD_H = 74;
const CARD_GAP = 12;
const LABEL_W = 56;

function contrastRatio(foreground, background) {
  const channel = value => {
    const normalized = parseInt(value, 16) / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  const luminance = color => 0.2126 * channel(color.slice(1, 3)) + 0.7152 * channel(color.slice(3, 5)) + 0.0722 * channel(color.slice(5, 7));
  const light = Math.max(luminance(foreground), luminance(background));
  const dark = Math.min(luminance(foreground), luminance(background));
  return num((light + 0.05) / (dark + 0.05));
}

function semanticStatus(art, ref) {
  for (const collection of ['entities', 'relations', 'claims', 'unknowns', 'inferences', 'metrics']) {
    const item = (art[collection] ?? []).find(entry => entry.id === ref);
    if (item) return collection === 'unknowns' ? 'unknown' : collection === 'inferences' ? 'inferred' : item.status ?? 'supported';
  }
  throw new Error(`找不到语义引用：${ref}`);
}

function makeScope(art) {
  const elements = [];
  const add = ({ id, kind, bbox, lineStyle, label }) => {
    const visible = (art.view?.elements ?? []).find(entry => entry.id === id);
    if (!visible) throw new Error(`view.elements 缺少可见元素：${id}`);
    const status = semanticStatus(art, visible.ref);
    if (visible.status && visible.status !== status) throw new Error(`可见元素状态与语义引用不一致：${id}`);
    const resolvedLine = lineStyle ?? visible.lineStyle ?? 'solid';
    if (status === 'unknown' && resolvedLine === 'solid') throw new Error(`未知元素不能使用实线：${id}`);
    elements.push({
      id,
      ref: visible.ref,
      kind,
      status,
      lineStyle: resolvedLine,
      bbox: bbox.map(num),
      ...(label ? { label } : {})
    });
  };
  return { elements, add };
}

/** 按标点收尾，实在没有标点才硬截——图上的半句话比没有更糟。 */
function trimToRoom(text, room) {
  const chars = Array.from(text);
  if (chars.length <= room) return text;
  const head = chars.slice(0, room).join('');
  const cut = Math.max(head.lastIndexOf('，'), head.lastIndexOf('。'), head.lastIndexOf('；'), head.lastIndexOf('、'), head.lastIndexOf('：'));
  if (cut >= Math.floor(room * 0.5)) return `${head.slice(0, cut)}…`;
  return `${chars.slice(0, room - 1).join('')}…`;
}

/** 数字用千分位，图上不出现 5 位以上裸数字。 */
const fmt = value => (value >= 10000 ? `${(value / 1000).toFixed(1)}k` : String(value));

function bandOf(art, elementId) {
  const element = (art.view.elements ?? []).find(item => item.id === elementId);
  if (!element) throw new Error(`依赖边的端点没有可见元素：${elementId}`);
  for (const band of art.view.bands ?? []) {
    if ((band.nodes ?? []).includes(elementId)) return band.id;
  }
  throw new Error(`模块没有归入任何分层：${elementId}`);
}

/**
 * 桌面版：1200×675。
 * 纵向 = 层（应用在上、其他在下），横向 = 模块，模块底部一条量条 = 代码行占比。
 */
function renderDesktop(art, outDir, semanticReport) {
  const width = canvas.width;
  const height = canvas.height;
  const draw = layout({ origin: [0, 0], angles: [0, 0] }, art.seed);
  const stock = paper(art.seed);
  const scope = makeScope(art);

  const bands = art.view.bands ?? [];
  if (bands.length === 0) throw new Error('layers 图法必须提供 bands');

  const elementsById = new Map((art.view.elements ?? []).map(item => [item.id, item]));
  const entityById = new Map((art.entities ?? []).map(item => [item.id, item]));
  const nodes = (art.view.elements ?? []).filter(item => item.kind === 'node');
  const lineOf = ref => entityById.get(ref)?.lineCount ?? 0;
  const fileOf = ref => entityById.get(ref)?.fileCount ?? 0;
  const maxLines = Math.max(1, ...nodes.map(item => lineOf(item.ref)));
  const totalLines = nodes.reduce((sum, item) => sum + lineOf(item.ref), 0) || 1;
  const totalFiles = nodes.reduce((sum, item) => sum + fileOf(item.ref), 0) || 1;
  const unknownSuffixes = new Set((art.unknowns ?? []).map(item => String(item.id).replace(/^u-/u, '')));
  const unknownCount = unknownSuffixes.size;

  const emitPath = (d, { color, lineWidth = 1.2, dash = '', dataRef, status, role, opacity = 1 }) => {
    draw.emit(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" stroke-linecap="round" stroke-linejoin="miter"${dash ? ` stroke-dasharray="${dash}"` : ''}${opacity === 1 ? '' : ` opacity="${opacity}"`}${dataRef ? ` data-ref="${esc(dataRef)}"` : ''}${status ? ` data-status="${esc(status)}"` : ''}${role ? ` data-role="${esc(role)}"` : ''}/>`
    );
  };

  // ── 几何骨架：一条基线，模块是从基线长出来的"楼"
  // 不用卡片：卡片是容器语言，会把体量差抹平。这里让形状本身携带数据。
  const BASE_Y = 520;
  const TOP_Y = 150;
  const BAR_W = 68;
  const BAR_GAP = 22;
  const GROUP_GAP = 14;
  const AXIS_X = 88;
  const AREA_LEFT = 122;
  const MAX_H = BASE_Y - TOP_Y - 4;
  const scale = value => Math.pow(Math.max(0, value) / maxLines, 0.5); // √ 压缩，否则除最大模块外全部塌成一条线
  const scaleY = value => num(BASE_Y - Math.max(10, scale(value) * MAX_H));

  draw.layer('paper');
  draw.emit(stock.base);

  // 极淡横线当绘图纸
  draw.layer('grid');
  for (let y = TOP_Y; y <= BASE_Y; y += 44) {
    draw.emit(`<line x1="${MARGIN.left}" y1="${y}" x2="${num(width - MARGIN.right)}" y2="${y}" stroke="${palette.mist}" stroke-width="0.35" opacity="0.07"/>`);
  }

  // 纵向刻度轴：给这排柱子一个读数基准。刻度按 √ 的位置落，并明写"√ 压缩"，
  // 不让等距的错觉替我们撒谎。
  draw.layer('prop');
  draw.emit(`<line x1="${AXIS_X}" y1="${TOP_Y}" x2="${AXIS_X}" y2="${BASE_Y}" stroke="${palette.ink}" stroke-width="0.7" opacity="0.3"/>`);
  [0, 5000, 10000, 20000].filter(value => value <= maxLines).forEach(value => {
    const y = scaleY(value);
    draw.emit(`<line x1="${num(AXIS_X - 5)}" y1="${y}" x2="${AXIS_X}" y2="${y}" stroke="${palette.ink}" stroke-width="0.7" opacity="0.34"/>`);
    draw.layer('type');
    typeBlock(draw, value === 0 ? '0' : (value >= 1000 ? `${value / 1000}k` : String(value)), { x: 44, y: num(y + 3), width: 38, size: 7.5, kind: 'sans', fill: palette.mist, maxChars: 6 });
    draw.layer('prop');
  });
  draw.layer('type');
  typeBlock(draw, '行数 √', { x: 40, y: num(TOP_Y - 8), width: 44, size: 7.5, kind: 'sans', fill: palette.mist, maxChars: 6 });

  // ── 标题区
  const repoTitle = String(art.copy?.title ?? art.source?.title ?? '仓库结构');
  draw.layer('type');
  typeBlock(draw, 'REPO STRUCTURE', { x: MARGIN.left, y: MARGIN.top + 10, width: 260, size: 9, kind: 'sans', spacing: 1.6, fill: palette.mist, maxChars: 20 });
  typeBlock(draw, repoTitle, { x: MARGIN.left, y: MARGIN.top + 44, width: 620, size: 25, kind: 'title', weight: 600, maxChars: 30 });
  const subtitle = art.copy?.subtitle ?? '';
  if (subtitle) {
    typeBlock(draw, subtitle, { x: MARGIN.left, y: MARGIN.top + 66, width: 640, size: 10.5, kind: 'sans', fill: palette.tone, maxChars: 70 });
  }

  // ── 读法：一行图注，不用图例框——图例框是仪表盘语言，会跟正文抢位置
  draw.layer('type');
  typeBlock(draw, '柱高 = 代码行数（√ 压缩）· 弧线 = import 依赖 · 柱下小字 = 文件数 / 占全仓', {
    x: MARGIN.left, y: num(MARGIN.top + 96), width: 620, size: 8.5, kind: 'sans', fill: palette.mist, maxChars: 60
  });

  // ── 排布：层内按行数降序，整行居中
  const groups = bands.map(band => {
    const items = (band.nodes ?? []).map(id => {
      const element = elementsById.get(id);
      if (!element) throw new Error(`分层引用了不存在的元素：${id}`);
      return { id, ref: element.ref, lines: lineOf(element.ref), files: fileOf(element.ref) };
    }).sort((a, b) => b.lines - a.lines);
    return { band, items };
  });
  const totalW = groups.reduce((sum, group, index) => {
    return sum + group.items.length * BAR_W + Math.max(0, group.items.length - 1) * BAR_GAP + (index ? GROUP_GAP : 0);
  }, 0);
  let cursor = num(AREA_LEFT + (width - MARGIN.right - AREA_LEFT - totalW) / 2);

  const position = new Map();
  const bandBoxes = [];

  // ── 基线与层括线
  draw.layer('prop');
  draw.emit(`<line x1="${MARGIN.left}" y1="${BASE_Y}" x2="${num(width - MARGIN.right)}" y2="${BASE_Y}" stroke="${palette.ink}" stroke-width="1" opacity="0.5"/>`);

  groups.forEach(group => {
    const groupLeft = cursor;
    group.items.forEach(item => {
      const h = num(Math.max(9, scale(item.lines) * MAX_H));
      const x = cursor;
      const y = num(BASE_Y - h);
      const isUnknown = unknownSuffixes.has(String(item.ref).replace(/^ent-/u, ''));
      const status = scopeStatus(art, item.id);

      // 柱体：极淡实心（5.5% 墨）+ 一条 2.6px 顶边 + 上方 0.7px 叠印细线。
      // 重心全压在顶边这条"地平线"上，柱身只提供体量，不抢线条。
      draw.layer('subject');
      draw.emit(`<rect x="${x}" y="${y}" width="${BAR_W}" height="${h}" fill="${palette.ink}" opacity="0.085" data-ref="${esc(item.id)}" data-status="${esc(status)}" data-role="node"/>`);
      // 顶边带两个下垂的"帽"，比一条平线更像建筑轮廓，也顺手封住左右转角。
      // 注意：unknown 说的是"依赖没抽到"，不是"体量不准"，所以不能把整根柱子打成虚线——
      // 那会让人以为数据不可靠。未知只在柱顶留一个小空心方块表示。
      draw.emit(`<path d="M${x} ${num(y + 7)}V${y}H${num(x + BAR_W)}V${num(y + 7)}" fill="none" stroke="${palette.ink}" stroke-width="2.6" stroke-linejoin="miter"/>`);
      if (isUnknown) {
        draw.emit(`<rect x="${num(x + BAR_W - 9)}" y="${num(BASE_Y - 9)}" width="5" height="5" fill="none" stroke="${palette.amber}" stroke-width="1.1"/>`);
      }
      draw.emit(`<line x1="${x}" y1="${y}" x2="${x}" y2="${BASE_Y}" stroke="${palette.ink}" stroke-width="0.6" opacity="0.26"/>`);
      draw.emit(`<line x1="${num(x + BAR_W)}" y1="${y}" x2="${num(x + BAR_W)}" y2="${BASE_Y}" stroke="${palette.ink}" stroke-width="0.6" opacity="0.26"/>`);;

      // 读数：绝对量 + 占全仓的份额。只给绝对量的话，29277 这个数本身没有参照。
      // 柱子够高就写在柱内顶部（信息图里数值贴在图元上最省眼），太矮才退回柱顶上方。
      draw.layer('type');
      const share = Math.round((item.lines / totalLines) * 100);
      const reading = fmt(item.lines);
      if (h >= 36) {
        typeBlock(draw, reading, { x: num(x + 7), y: num(y + 14), width: num(BAR_W - 8), size: 8, kind: 'sans', fill: palette.tone, maxChars: 12 });
      } else {
        typeBlock(draw, reading, { x: num(x + 1), y: num(y - 5), width: num(BAR_W + 8), size: 8, kind: 'sans', fill: palette.mist, maxChars: 12 });
      }

      // 柱底往下引一根 5px 的短线，标注才和柱子是一体的
      draw.layer('prop');
      draw.emit(`<line x1="${num(x + 10)}" y1="${BASE_Y}" x2="${num(x + 10)}" y2="${num(BASE_Y + 6)}" stroke="${palette.ink}" stroke-width="0.8" opacity="0.4"/>`);
      draw.layer('type');
      const label = String(entityById.get(item.ref)?.label ?? item.id);
      typeBlock(draw, label, { x, y: num(BASE_Y + 19), width: num(BAR_W + 2), size: 8.5, kind: 'mono', fill: palette.ink, maxChars: 12 });
      // 占比放在柱下：柱内只留绝对量，柱下这句同时给出"文件数 + 份额"
      const sub = share >= 3 ? `${item.files} 文件 · ${share}%` : `${item.files} 文件`;
      typeBlock(draw, sub, { x, y: num(BASE_Y + 30), width: num(BAR_W + 8), size: 7.5, kind: 'sans', fill: palette.mist, maxChars: 12 });

      position.set(item.id, { x, y, w: BAR_W, h, cx: num(x + BAR_W / 2), top: y });
      scope.add({ id: item.id, kind: 'node', bbox: [x, y, num(x + BAR_W), BASE_Y], lineStyle: isUnknown ? 'dashed' : 'solid' });
      cursor = num(cursor + BAR_W + BAR_GAP);
    });

    cursor = num(cursor - BAR_GAP); // 段末没有间隙
    const groupRight = num(cursor);
    // 层隔板：一条比柱名更靠下的短线，把"这组属于同一层"说出来；层名压在隔板左端
    draw.layer('prop');
    draw.emit(`<line x1="${groupLeft}" y1="${BASE_Y + 46}" x2="${groupRight}" y2="${BASE_Y + 46}" stroke="${palette.ink}" stroke-width="2" opacity="0.34"/>`);
    draw.emit(`<line x1="${groupLeft}" y1="${BASE_Y + 46}" x2="${groupLeft}" y2="${BASE_Y + 53}" stroke="${palette.ink}" stroke-width="2" opacity="0.34"/>`);
    draw.layer('type');
    typeBlock(draw, group.band.label ?? group.band.id, { x: groupLeft, y: num(BASE_Y + 64), width: 96, size: 8, kind: 'sans', spacing: 0.8, fill: palette.tone, maxChars: 6 });

    bandBoxes.push({ id: group.band.id, bbox: [groupLeft, TOP_Y, groupRight, BASE_Y] });
    cursor = num(cursor + GROUP_GAP);
  });

  // ── 依赖：从源柱顶抛出弧线落到目标柱顶，方向和证据状态都靠线本身说
  (art.view.edges ?? []).forEach((edge, index) => {
    const relation = (art.relations ?? []).find(item => item.id === edge.ref);
    if (!relation) throw new Error(`依赖引用了不存在的 relation：${edge.ref}`);
    const fromNode = `node-${String(relation.from).replace(/^ent-/u, '')}`;
    const toNode = `node-${String(relation.to).replace(/^ent-/u, '')}`;
    const from = position.get(fromNode);
    const to = position.get(toNode);
    if (!from || !to) throw new Error(`依赖端点没有画出：${relation.id}`);

    const status = semanticStatus(art, relation.id);
    const color = status === 'supported' ? palette.teal : palette.amber;
    const dash = status === 'supported' ? '' : '4 3';

    const fromX = from.cx;
    const fromY = num(from.top - 2);
    const toX = to.cx;
    const toY = num(to.top - 2);
    const lift = Math.max(38, Math.abs(toX - fromX) * 0.2) + index * 18;
    const cx = num((fromX + toX) / 2);
    const cy = num(Math.min(fromY, toY) - lift);

    draw.layer('prop');
    emitPath(`M${fromX} ${fromY}Q${cx} ${cy} ${toX} ${toY}`, { color, lineWidth: 1.5, dash, dataRef: edge.id, status, role: 'edge' });
    // 起点落一个实心小点，箭头落在终点：一眼分清谁依赖谁
    draw.emit(`<circle cx="${fromX}" cy="${fromY}" r="2.6" fill="${color}"/>`);

    const tx = toX - cx;
    const ty = toY - cy;
    const len = Math.hypot(tx, ty) || 1;
    const ux = tx / len;
    const uy = ty / len;
    const px = -uy;
    const py = ux;
    const back = 7;
    const half = 3.4;
    draw.emit(
      `<path d="M${toX} ${toY}L${num(toX - ux * back + px * half)} ${num(toY - uy * back + py * half)}L${num(toX - ux * back - px * half)} ${num(toY - uy * back - py * half)}Z" fill="${color}" data-ref="${esc(edge.id)}" data-status="${esc(status)}" data-role="arrowhead"/>`
    );

    const left = Math.min(fromX, toX);
    const right = Math.max(fromX, toX);
    scope.add({
      id: edge.id,
      kind: 'edge',
      bbox: [num(left - 6), num(Math.min(cy, fromY, toY)), num(right + 6), num(Math.max(fromY, toY))],
      lineStyle: dash ? 'dashed' : 'solid',
      label: relation.label
    });
  });

  // ── 底部结论
  const claim = (art.claims ?? []).find(item => item.id === art.view.focus) ?? (art.claims ?? [])[0];
  const ruleY = num(height - 52);
  draw.layer('prop');
  draw.emit(`<line x1="${MARGIN.left}" y1="${ruleY}" x2="${num(width - MARGIN.right)}" y2="${ruleY}" stroke="${palette.mist}" stroke-width="0.6"/>`);
  draw.layer('type');
  if (claim) {
    typeBlock(draw, claim.text, { x: MARGIN.left, y: num(height - 30), width: num(width - MARGIN.left - MARGIN.right - 210), size: 10.5, kind: 'sans', fill: palette.ink, maxChars: 140 });
  }
  const edgeCount = (art.view.edges ?? []).length;
  // 之前写「2 条依赖 · 其中 4 条未确认」是错的：unknown 标的是"这个模块的依赖没抽到"，
  // 不是"某条依赖本身待确认"。两者混在一句里会让人以为有 6 条边。
  const footNote = unknownCount > 0
    ? `${edgeCount} 条依赖边 · ${unknownCount} 个模块的依赖未确认`
    : `${edgeCount} 条依赖边 · 均有 import 证据`;
  typeBlock(draw, `${nodes.length} 模块 · ${totalFiles} 文件 · ${fmt(totalLines)} 行`, { x: num(width - MARGIN.right - 244), y: num(height - 40), width: 244, size: 8, kind: 'sans', fill: palette.mist, maxChars: 28 });
  typeBlock(draw, footNote, { x: num(width - MARGIN.right - 244), y: num(height - 28), width: 244, size: 8, kind: 'sans', fill: palette.mist, maxChars: 26 });

  const textOverflow = draw.text.filter(line => line.box[0] < 20 || line.box[1] < 12 || line.box[2] > width - 8 || line.box[3] > height - 4 || line.box[2] - line.box[0] > line.width + 0.01);
  if (textOverflow.length) throw new Error(`文字超框：${textOverflow.map(line => line.text).join('、')}`);
  const contrast = {
    ink: contrastRatio(palette.ink, palette.paper),
    tone: contrastRatio(palette.tone, palette.paper),
    teal: contrastRatio(palette.teal, palette.paper),
    amberText: contrastRatio(palette.amber, palette.paper)
  };
  if (contrast.ink < 4.5 || contrast.tone < 4.5) throw new Error(`文字对比度不足：${JSON.stringify(contrast)}`);

  draw.layer('texture');
  draw.emit(stock.grain);

  const format = entries => entries.map(entry => `    ${entry}`).join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="scene-title scene-desc" xml:lang="zh-CN">
  <title id="scene-title">${esc(repoTitle)}</title>
  <desc id="scene-desc">${esc(art.intent?.text ?? '')}</desc>
  <defs>${stock.defs}</defs>
${layers.map(layer => `  <g id="${layer}">\n${format(draw.groups[layer])}\n  </g>`).join('\n')}
</svg>\n`;

  const scene = {
    version: 2,
    id: art.id,
    grammar: art.view.grammar,
    seed: art.seed,
    canvas: { width, height, viewBox: `0 0 ${width} ${height}` },
    source: art.source,
    focus: art.view.focus,
    elements: scope.elements,
    bands: bandBoxes,
    metrics: { textCount: draw.text.length, textOverflow, contrast, bands: bands.length, nodes: nodes.length, semanticChecks: semanticReport?.checks },
    svg: { file: `${art.id}.svg`, bytes: Buffer.byteLength(svg), sha1: sha1(svg) }
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${art.id}.svg`), svg);
  writeFileSync(join(outDir, `${art.id}.scene.json`), `${JSON.stringify(scene, null, 2)}\n`);
  return scene;
}

function scopeStatus(art, elementId) {
  const element = (art.view.elements ?? []).find(item => item.id === elementId);
  if (!element) throw new Error(`view.elements 缺少可见元素：${elementId}`);
  return semanticStatus(art, element.ref);
}

function renderMobile(art, outDir, semanticReport) {
  const width = 390;
  const draw = layout({ origin: [0, 0], angles: [0, 0] }, art.seed);
  const stock = paper(art.seed);
  const scope = makeScope(art);
  const entityById = new Map((art.entities ?? []).map(item => [item.id, item]));
  const nodes = (art.view.elements ?? []).filter(item => item.kind === 'node');
  const maxLines = Math.max(1, ...nodes.map(item => entityById.get(item.ref)?.lineCount ?? 0));

  draw.layer('paper');
  draw.emit(`<rect width="${width}" height="860" fill="${palette.paper}"/>`);

  const repoTitle = String(art.copy?.title ?? art.source?.title ?? '仓库结构');
  draw.layer('type');
  typeBlock(draw, 'REPO STRUCTURE', { x: 24, y: 34, width: 240, size: 8.5, kind: 'sans', spacing: 1.5, fill: palette.mist, maxChars: 20 });
  typeBlock(draw, repoTitle, { x: 24, y: 66, width: 342, size: 19, kind: 'title', weight: 600, maxChars: 22 });
  if (art.copy?.subtitle) {
    typeBlock(draw, art.copy.subtitle, { x: 24, y: 88, width: 342, size: 10, kind: 'sans', fill: palette.tone, maxChars: 40 });
  }

  const bandBoxes = [];
  let y = 132;
  for (const band of art.view.bands ?? []) {
    draw.layer('type');
    draw.emit(`<line x1="24" y1="${y - 8}" x2="366" y2="${y - 8}" stroke="${palette.mist}" stroke-width="0.6"/>`);
    typeBlock(draw, band.label ?? band.id, { x: 24, y: y + 6, width: 60, size: 9.5, kind: 'sans', fill: palette.tone, maxChars: 4 });
    y += 18;

    for (const nodeId of band.nodes ?? []) {
      const element = (art.view.elements ?? []).find(item => item.id === nodeId);
      const entity = entityById.get(element.ref) ?? {};
      const rowH = 44;
      const rawSummary = typeof entity.summary === 'string' ? entity.summary.trim() : '';
      const stripped = rawSummary.replace(/^\d+\s*个文件[，,]\s*/u, '');
      const summary = /^平铺在模块根目录/u.test(stripped) ? '' : trimToRoom(stripped, 26);

      // 和桌面版一样不画卡片：一行一条分隔线 + 左侧一小段墨条，
      // 白底圆角框在窄屏上会变成"十个胶囊"，和桌面那版不是同一套语言。
      draw.layer('subject');
      draw.emit(`<rect x="24" y="${y}" width="342" height="${rowH}" fill="none" data-ref="${esc(nodeId)}" data-status="${esc(scopeStatus(art, nodeId))}" data-role="node"/>`);
      draw.emit(`<line x1="24" y1="${num(y + rowH)}" x2="366" y2="${num(y + rowH)}" stroke="${palette.mist}" stroke-width="0.5" opacity="0.55"/>`);
      draw.emit(`<line x1="24" y1="${num(y + 6)}" x2="24" y2="${num(y + rowH - 6)}" stroke="${palette.ink}" stroke-width="2.4" opacity="0.35"/>`);

      // 没有摘要的模块不占那行，名称与统计一起往中间收，别留一条空带
      const hasSummary = Boolean(summary);
      draw.layer('type');
      typeBlock(draw, String(entity.label ?? nodeId), { x: 34, y: y + (hasSummary ? 17 : 20), width: 220, size: 11, kind: 'mono', fill: palette.ink, maxChars: 24 });
      if (hasSummary) {
        typeBlock(draw, summary, { x: 34, y: y + 30, width: 320, size: 7.8, kind: 'sans', fill: palette.tone, maxChars: 30 });
      }
      typeBlock(draw, `${entity.fileCount ?? 0} 文件 · ${fmt(entity.lineCount ?? 0)} 行`, { x: 34, y: y + (hasSummary ? 41 : 34), width: 220, size: 8, kind: 'sans', fill: palette.mist, maxChars: 24 });
      y += rowH + 5;
      scope.add({ id: nodeId, kind: 'node', bbox: [24, y - rowH - 5, 366, y - 5] });
    }
    bandBoxes.push({ id: band.id, bbox: [24, y - 20, 366, y - 6] });
    y += 6;
  }

  const claim = (art.claims ?? []).find(item => item.id === art.view.focus);
  if (claim) {
    draw.layer('type');
    draw.emit(`<line x1="24" y1="${y}" x2="366" y2="${y}" stroke="${palette.mist}" stroke-width="0.6"/>`);
    typeBlock(draw, claim.text, { x: 24, y: y + 18, width: 342, size: 10, kind: 'sans', fill: palette.ink, maxChars: 44 });
  }

  draw.layer('texture');
  draw.emit(stock.grain);

  const format = entries => entries.map(entry => `    ${entry}`).join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="860" viewBox="0 0 ${width} 860" role="img" aria-labelledby="mobile-scene-title" xml:lang="zh-CN">
  <title id="mobile-scene-title">${esc(repoTitle)}</title>
  <desc id="mobile-scene-desc">${esc(art.intent?.text ?? '')}</desc>
  <defs>${stock.defs}</defs>
${layers.map(layer => `  <g id="${layer}">\n${format(draw.groups[layer])}\n  </g>`).join('\n')}
</svg>\n`;

  const maxContentY = Math.max(...draw.text.map(item => item.box[3]), ...scope.elements.map(item => item.bbox[3]));
  const scene = {
    version: 2,
    id: `${art.id}.mobile`,
    grammar: art.view.grammar,
    seed: art.seed,
    canvas: { width, height: 860, viewBox: `0 0 ${width} 860` },
    source: art.source,
    focus: art.view.focus,
    elements: scope.elements,
    bands: bandBoxes,
    metrics: { textCount: draw.text.length, maxContentY: num(maxContentY), maxHeight: 860, semanticChecks: semanticReport?.checks },
    svg: { file: `${art.id}.mobile.svg`, bytes: Buffer.byteLength(svg), sha1: sha1(svg) }
  };

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `${art.id}.mobile.svg`), svg);
  writeFileSync(join(outDir, `${art.id}.mobile.scene.json`), `${JSON.stringify(scene, null, 2)}\n`);
  return scene;
}

export function buildLayers(art, outDir, semanticReport) {
  return {
    desktop: renderDesktop(art, outDir, semanticReport),
    mobile: renderMobile(art, outDir, semanticReport)
  };
}