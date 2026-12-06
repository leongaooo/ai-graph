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
import { advance, canvas, esc, layout, palette, paper, typeBlock } from './ink.mjs';

const layers = ['paper', 'grid', 'env', 'subject', 'prop', 'type', 'texture'];
const sha1 = value => createHash('sha1').update(value).digest('hex');
const num = value => Number(value.toFixed(2));

const MARGIN = { left: 40, right: 40, top: 28 };

// 动效不放进来。教训：CSS 动画在无头渲染、邮件预览、部分导出管线里不推进，
// 带 fill-mode 的元素会永久停在初始帧——条直接空白。静态 SVG 的第一职责是"任何地方都完整"，
// "演出来"交给宿主产品（码探浮层自己做淡入）。
const MOTION = '';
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

  // 实线路径用 pathLength=1 归一化长度，入场时可以从头描到尾；
  // 虚线状态本身要占 stroke-dasharray，就不给它做描边动画。
  const emitPath = (d, { color, lineWidth = 1.2, dash = '', dataRef, status, role, opacity = 1, motion = null }) => {
    // 弧线不做入场动画：dash/opacity 两种做法在部分渲染环境里会把线吞掉，
    // 一张结构图宁可少一个动效，也不能少一条依赖。
    const trace = '';
    draw.emit(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" stroke-linecap="round" stroke-linejoin="miter"${dash ? ` stroke-dasharray="${dash}"` : ''}${opacity === 1 ? '' : ` opacity="${opacity}"`}${trace}${dataRef ? ` data-ref="${esc(dataRef)}"` : ''}${status ? ` data-status="${esc(status)}"` : ''}${role ? ` data-role="${esc(role)}"` : ''}/>`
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

  // ── 用明度分级，而不是给所有柱子同一块灰。
  // 同一块灰是 Excel 语言：十一根柱子长得一样重，读者得逐根读数字才知道谁重要。
  // 按体量分五档明度，最大的那根近乎实心墨，视线第一眼就会被它抓住——
  // 明度在这里既是层次也是信息（冗余编码，不让任何一根柱子独自承担读数）。
  const WEIGHT = [0.86, 0.4, 0.24, 0.15, 0.09];
  const weightOf = lines => {
    const ratio = lines / maxLines;
    return WEIGHT[ratio >= 0.5 ? 0 : ratio >= 0.2 ? 1 : ratio >= 0.08 ? 2 : ratio >= 0.02 ? 3 : 4];
  };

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

  // ── 标题区：标题写成结论，不写成名词。
  // "ai-graph" 这种标题什么也没说；一句带着数字的判断才是这张图存在的理由。
  const repoTitle = String(art.copy?.title ?? art.source?.title ?? '仓库结构');
  const lineTotal = nodes.reduce((sum, node) => sum + (entityById.get(node.ref)?.lineCount ?? 0), 0) || 1;
  const heaviest = [...nodes].sort((a, b) => (entityById.get(b.ref)?.lineCount ?? 0) - (entityById.get(a.ref)?.lineCount ?? 0))[0];
  const heaviestShare = Math.round(((entityById.get(heaviest?.ref)?.lineCount ?? 0) / lineTotal) * 100);
  const heaviestName = String(entityById.get(heaviest?.ref)?.label ?? '');
  const headline = heaviestShare >= 45
    ? `${heaviestShare}% 的代码堆在 ${heaviestName} 一个模块里`
    : `${heaviestName} 最大，也只占 ${heaviestShare}%`;
  draw.layer('type');
  typeBlock(draw, `REPO STRUCTURE · ${repoTitle}`, { x: MARGIN.left, y: MARGIN.top + 10, width: 520, size: 9, kind: 'sans', spacing: 1.6, fill: palette.mist, maxChars: 44 });
  typeBlock(draw, headline, { x: MARGIN.left, y: MARGIN.top + 46, width: 860, size: 27, kind: 'title', weight: 600, maxChars: 34 });
  const subtitle = art.copy?.subtitle ?? '';
  if (subtitle) {
    typeBlock(draw, subtitle, { x: MARGIN.left, y: MARGIN.top + 72, width: 900, size: 10, kind: 'sans', fill: palette.tone, maxChars: 90 });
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
      draw.emit(`<rect x="${x}" y="${y}" width="${BAR_W}" height="${h}" fill="${palette.ink}" opacity="${weightOf(item.lines)}" data-ref="${esc(item.id)}" data-status="${esc(status)}" data-role="node"/>`);
      // 顶边带两个下垂的"帽"，比一条平线更像建筑轮廓，也顺手封住左右转角。
      // 注意：unknown 说的是"依赖没抽到"，不是"体量不准"，所以不能把整根柱子打成虚线——
      // 那会让人以为数据不可靠。未知只在柱顶留一个小空心方块表示。
      // 实心墨柱上，帽要反白才看得见——深色柱顶压一道白线，轮廓才立得住
      const capFill = weightOf(item.lines) > 0.5 ? palette.paper : palette.ink;
      draw.emit(`<path d="M${x} ${num(y + 7)}V${y}H${num(x + BAR_W)}V${num(y + 7)}" fill="none" stroke="${capFill}" stroke-width="2.6" stroke-linejoin="miter"/>`);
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
        // 实心墨柱上的读数必须反白，否则就是黑底黑字
        const onInk = weightOf(item.lines) > 0.5;
        typeBlock(draw, reading, { x: num(x + 7), y: num(y + 14), width: num(BAR_W - 8), size: 8, kind: 'sans', fill: onInk ? palette.paper : palette.tone, maxChars: 12 });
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
    emitPath(`M${fromX} ${fromY}Q${cx} ${cy} ${toX} ${toY}`, { color, lineWidth: 1.5, dash, dataRef: edge.id, status, role: 'edge', motion: 0.55 + index * 0.32 });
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
    // 标题已经说了"谁最大"，这段就别用同样重的字号再说一遍，降成图注的口气
    typeBlock(draw, claim.text, { x: MARGIN.left, y: num(height - 32), width: num(width - MARGIN.left - MARGIN.right - 240), size: 9, kind: 'sans', fill: palette.tone, maxChars: 150 });
  }
  const edgeCount = (art.view.edges ?? []).length;
  // 之前写「2 条依赖 · 其中 4 条未确认」是错的：unknown 标的是"这个模块的依赖没抽到"，
  // 不是"某条依赖本身待确认"。两者混在一句里会让人以为有 6 条边。
  const footNote = unknownCount > 0
    ? `${edgeCount} 条依赖边 · ${unknownCount} 个模块的依赖未确认`
    : `${edgeCount} 条依赖边 · 均有 import 证据`;
  // 总量在上方副标里已经写过，别再重复一遍；这里只放主图没表达的那件事
  typeBlock(draw, footNote, { x: num(width - MARGIN.right - 268), y: num(height - 32), width: 268, size: 8, kind: 'sans', fill: palette.mist, maxChars: 32 });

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
  // 移动端不是桌面图的缩小版。390px 宽只放得下三四根柱子，"十一柱并排"必然塌成牙签，
  // 所以这里换了信息架构：先给结论（谁最大、占多少），再给一条 100% 占比带看全貌，
  // 然后按层摊开横条——横条左侧能放长标签，读者不用歪头也不用缩放。
  // 依据：Proteus(CHI'24) 的移动适配三层级（拓扑→参考系→图元）、Datawrapper/Pudding 的
  // "移动端横条优于竖条、≤7 条、直接标注不设图例"、以及"标题写结论不写名词"。
  const width = 390;
  const M = 30;
  const inner = width - M * 2;
  const draw = layout({ origin: [0, 0], angles: [0, 0] }, art.seed);
  const stock = paper(art.seed);
  const scope = makeScope(art);
  const entityById = new Map((art.entities ?? []).map(item => [item.id, item]));
  const elementById = new Map((art.view.elements ?? []).map(item => [item.id, item]));
  const nodes = (art.view.elements ?? []).filter(item => item.kind === 'node');
  const rows = nodes.map(item => {
    const entity = entityById.get(item.ref) ?? {};
    return {
      id: item.id,
      label: String(entity.label ?? item.id),
      files: Number(entity.fileCount ?? 0),
      lines: Number(entity.lineCount ?? 0),
      element: item
    };
  });
  const totalLines = rows.reduce((sum, row) => sum + row.lines, 0) || 1;
  const totalFiles = rows.reduce((sum, row) => sum + row.files, 0);
  const maxLines = Math.max(1, ...rows.map(row => row.lines));
  const shareOf = row => row.lines / totalLines;
  // 和桌面同一套明度语汇：越大的模块越实。移动端整体压一档，免得实心条太重压住字。
  const weightOf = lines => {
    const ratio = lines / Math.max(1, ...rows.map(row => row.lines));
    return [0.78, 0.38, 0.24, 0.15, 0.1][ratio >= 0.5 ? 0 : ratio >= 0.2 ? 1 : ratio >= 0.08 ? 2 : ratio >= 0.02 ? 3 : 4];
  };
  const pct = value => Math.round(value * 100);
  const ranked = [...rows].sort((a, b) => b.lines - a.lines);
  const top = ranked[0];
  const unknownIds = rows.filter(row => scopeStatus(art, row.id) === 'unknown').map(row => row.label);

  // 结论块：只有真的存在"一家独大"时才这么写，否则别硬造标题
  const topShare = pct(shareOf(top));

  draw.layer('paper');
  draw.emit(`<rect width="${width}" height="2200" fill="${palette.paper}"/>`);

  draw.layer('type');
  typeBlock(draw, 'REPO STRUCTURE', { x: M, y: 34, width: inner, size: 7.5, kind: 'sans', spacing: 2, fill: palette.mist, maxChars: 16 });
  const repoTitle = String(art.copy?.title ?? art.source?.title ?? '仓库结构');
  typeBlock(draw, repoTitle, { x: M, y: 60, width: inner, size: 18, kind: 'title', weight: 600, maxChars: 24 });
  typeBlock(draw, `${totalFiles} 文件 · ${fmt(totalLines)} 行 · ${rows.length} 模块`, {
    x: M, y: 80, width: inner, size: 8.5, kind: 'sans', fill: palette.tone, maxChars: 34
  });

  draw.layer('prop');
  draw.emit(`<line x1="${M}" y1="100" x2="${width - M}" y2="100" stroke="${palette.mist}" stroke-width="0.6"/>`);

  // ── 一、结论先说：一个巨大的比例数字
  draw.layer('type');
  typeBlock(draw, `${topShare}%`, { x: M, y: 172, width: 220, size: 74, kind: 'title', weight: 600, fill: palette.ink, maxChars: 4 });
  typeBlock(draw, `的代码都在 ${top.label} 里`, { x: M, y: 206, width: inner, size: 12, kind: 'sans', fill: palette.tone, maxChars: 26 });
  typeBlock(draw, `${fmt(top.lines)} 行 / ${top.files} 个文件，第二名 ${ranked[1]?.label ?? '—'} 只有 ${pct(shareOf(ranked[1] ?? top))}%`, {
    x: M, y: 220, width: inner, size: 8.5, kind: 'sans', fill: palette.mist, maxChars: 44
  });

  // ── 二、占比带：一条 100% 宽的横条，宽度就是份额
  const bandY = 254;
  const bandH = 30;
  draw.layer('subject');
  let cursor = M;
  const bandBoxes = [];
  // 移动端一条带上超过 7 段就成了碎齿，读者数不出也认不出。
  // 体量 < 2.5% 的合并成"其他 N 个"，它们的精确值在下面分层横条里一个不少。
  const keep = rows.length > 7 ? rows.filter(row => shareOf(row) >= 0.03) : rows;
  const merged = rows.filter(row => !keep.includes(row));
  const segments = merged.length
    ? [...keep, { id: 'band-rest', label: `其他 ${merged.length} 个`, files: merged.reduce((n, r) => n + r.files, 0), lines: merged.reduce((n, r) => n + r.lines, 0), rest: true }]
    : rows;
  for (const row of segments) {
    const w = Math.max(2.2, shareOf(row) * inner);
    const emphasize = row.id === top.id;
    draw.emit(`<rect x="${num(cursor)}" y="${bandY}" width="${num(Math.max(1, w - 1.4))}" height="${bandH}" fill="${palette.ink}" opacity="${emphasize ? 0.88 : row.rest ? 0.1 : 0.22}" data-ref="${esc(row.id)}" data-status="${row.rest ? 'inferred' : esc(scopeStatus(art, row.id))}" data-role="node"/>`);
    if (w > 40) {
      draw.layer('type');
      typeBlock(draw, row.label, { x: num(cursor + 5), y: bandY + 17, width: num(w - 8), size: 7.5, kind: 'mono', fill: emphasize ? palette.paper : palette.tone, maxChars: 10 });
      draw.layer('subject');
    }
    if (!row.rest) scope.add({ id: row.id, kind: 'node', bbox: [cursor, bandY, cursor + w, bandY + bandH] });
    cursor += w;
  }
  draw.layer('type');
  typeBlock(draw, '每一段的宽度 = 该模块占全仓行数的比例', { x: M, y: bandY + bandH + 18, width: inner, size: 7.5, kind: 'sans', fill: palette.mist, maxChars: 30 });

  // ── 三、按层摊开：横条 + 直接标注
  let y = bandY + bandH + 58;
  draw.layer('type');
  typeBlock(draw, '按层看', { x: M, y, width: inner, size: 9.5, kind: 'sans', spacing: 1.2, fill: palette.tone, maxChars: 8 });
  y += 10;
  draw.layer('prop');
  draw.emit(`<line x1="${M}" y1="${y}" x2="${width - M}" y2="${y}" stroke="${palette.ink}" stroke-width="0.8" opacity="0.5"/>`);
  y += 26;

  // 体量决定字号和条粗，而不是所有行一个模子。这样一屏里会出现"重—轻"的节奏，
  // 眼睛先落在大模块上，再往下扫细节，不用逐行读数字。
  const TIER = [
    { size: 19, bar: 9, row: 88, gap: 6 },
    { size: 15, bar: 7, row: 70, gap: 6 },
    { size: 12.5, bar: 5, row: 56, gap: 6 },
    { size: 10.5, bar: 3.4, row: 46, gap: 5 }
  ];
  const tierOf = share => (share >= 0.4 ? 0 : share >= 0.15 ? 1 : share >= 0.05 ? 2 : 3);

  for (const band of art.view.bands ?? []) {
    const bandStartY = y;
    y += 10;
    draw.layer('prop');
    draw.emit(`<line x1="${M}" y1="${num(y - 3)}" x2="${M + 10}" y2="${num(y - 3)}" stroke="${palette.ink}" stroke-width="1.4" opacity="0.45"/>`);
    draw.layer('type');
    typeBlock(draw, String(band.label ?? band.id), { x: M + 16, y, width: 90, size: 8.5, kind: 'sans', spacing: 1.4, fill: palette.tone, maxChars: 6 });
    y += 10;

    for (const nodeId of band.nodes ?? []) {
      const row = rows.find(item => item.id === nodeId);
      if (!row) continue;
      const share = shareOf(row);
      const tier = TIER[tierOf(share)];
      const rowH = tier.row;
      const rowIndex = rows.indexOf(row);
      const barW = Math.max(2.5, Math.sqrt(row.lines / maxLines) * inner);
      const nameY = y + tier.size + 6;

      draw.layer('type');
      typeBlock(draw, row.label, { x: M, y: nameY, width: inner - 96, size: tier.size, kind: 'mono', fill: palette.ink, maxChars: 20 });
      const lineLabel = `${fmt(row.lines)} 行`;
      const valueSize = Math.max(8.5, tier.size * 0.62);
      typeBlock(draw, lineLabel, { x: width - M - advance(lineLabel, valueSize), y: nameY, width: 96, size: valueSize, kind: 'sans', fill: palette.tone, maxChars: 14 });

      draw.layer('subject');
      draw.emit(`<rect x="${M}" y="${num(nameY + 7)}" width="${num(barW)}" height="${tier.bar}" fill="${palette.ink}" opacity="${weightOf(row.lines)}" data-ref="${esc(nodeId)}" data-status="${esc(scopeStatus(art, nodeId))}" data-role="node"/>`);

      draw.layer('type');
      typeBlock(draw, `${row.files} 文件 · ${share < 0.005 ? `<1` : pct(share)}%`, { x: M, y: num(nameY + tier.bar + 20), width: inner, size: Math.max(7.5, tier.size * 0.56), kind: 'sans', fill: palette.mist, maxChars: 22 });

      draw.layer('prop');
      draw.emit(`<line x1="${M}" y1="${num(y + rowH - 7)}" x2="${width - M}" y2="${num(y + rowH - 7)}" stroke="${palette.mist}" stroke-width="0.5" opacity="0.55"/>`);
      scope.add({ id: nodeId, kind: 'node', bbox: [M, y, width - M, y + rowH - 7] });
      y += rowH;
    }
    bandBoxes.push({ id: band.id, bbox: [M, bandStartY - 8, width - M, y - 8] });
    y += 16;
  }

  // ── 四、依赖：只有两条，别画网，写成句子更快
  y += 8;
  draw.layer('prop');
  draw.emit(`<line x1="${M}" y1="${y}" x2="${width - M}" y2="${y}" stroke="${palette.ink}" stroke-width="0.8" opacity="0.5"/>`);
  y += 22;
  draw.layer('type');
  const edges = art.view.edges ?? [];
  typeBlock(draw, `依赖 · ${edges.length} 条`, { x: M, y, width: inner, size: 9.5, kind: 'sans', spacing: 1.2, fill: palette.tone, maxChars: 10 });
  y += 20;
  for (const edge of edges) {
    const relation = (art.relations ?? []).find(item => item.id === edge.ref);
    if (!relation) throw new Error(`依赖引用了不存在的 relation：${edge.ref}`);
    const nameOf = ref => rows.find(item => item.id === `node-${String(ref).replace(/^ent-/u, '')}`)?.label ?? String(ref);
    const text = `${nameOf(relation.from)} → ${nameOf(relation.to)}`;
    draw.layer('prop');
    draw.emit(`<line x1="${M}" y1="${num(y - 8)}" x2="${M}" y2="${num(y + 1)}" stroke="${palette.teal}" stroke-width="2.2" opacity="0.85"/>`);
    draw.layer('type');
    typeBlock(draw, text, { x: M + 12, y, width: inner - 12, size: 10, kind: 'mono', fill: palette.ink, maxChars: 24 });
    y += 19;
  }
  if (unknownIds.length) {
    y += 4;
    draw.layer('amber');
    draw.emit(`<rect x="${M}" y="${num(y - 8)}" width="6" height="6" fill="none" stroke="${palette.amber}" stroke-width="0.9"/>`);
    draw.layer('type');
    typeBlock(draw, `${unknownIds.length} 个模块没查到依赖：${unknownIds.join('、')}`, { x: M + 12, y, width: inner - 12, size: 8, kind: 'sans', fill: palette.tone, maxChars: 40 });
    y += 16;
  }

  // ── 五、证据脚注
  const claim = (art.claims ?? []).find(item => item.id === art.view.focus);
  if (claim) {
    y += 10;
    draw.layer('type');
    typeBlock(draw, claim.text, { x: M, y, width: inner, size: 9.5, kind: 'sans', fill: palette.ink, maxChars: 40 });
    y += Math.ceil(claim.text.length / 40) * 12 + 8;
  }
  draw.layer('type');
  typeBlock(draw, '条长按行数开方 · 模块与依赖均可回指 repomap.json', {
    x: M, y: y + 6, width: inner, size: 7, kind: 'sans', fill: palette.mist, maxChars: 30
  });
  const height = Math.ceil(Math.max(y + 40, 760));

  // 画布高度在算完内容后才知道，先补一层纸和颗粒
  draw.layer('paper');
  draw.emit(`<rect width="${width}" height="${height}" fill="${palette.paper}"/>`);
  draw.layer('texture');
  draw.emit(stock.grain);

  const format = entries => entries.map(entry => `    ${entry}`).join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="mobile-scene-title" xml:lang="zh-CN">
  <title id="mobile-scene-title">${esc(repoTitle)} · ${top.label} 占全仓 ${topShare}% 的行数</title>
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
    canvas: { width, height, viewBox: `0 0 ${width} ${height}` },
    source: art.source,
    focus: art.view.focus,
    elements: scope.elements,
    bands: bandBoxes,
    metrics: { textCount: draw.text.length, maxContentY: num(maxContentY), maxHeight: height, semanticChecks: semanticReport?.checks },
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