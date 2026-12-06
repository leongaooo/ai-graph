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

  const nodes = (art.view.elements ?? []).filter(item => item.kind === 'node');
  const entityById = new Map((art.entities ?? []).map(item => [item.id, item]));
  const maxLines = Math.max(1, ...nodes.map(item => entityById.get(item.ref)?.lineCount ?? 0));
  const totalLines = nodes.reduce((sum, item) => sum + (entityById.get(item.ref)?.lineCount ?? 0), 0) || 1;
  const unknownSuffixes = new Set((art.unknowns ?? []).map(item => String(item.id).replace(/^u-/u, '')));
  const unknownCount = unknownSuffixes.size;

  const emitRect = ({ x, y, w, h, fill, stroke = 'none', strokeWidth = 0, dash = '', radius = 0, dataRef, status, role }) => {
    draw.emit(
      `<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash ? ` stroke-dasharray="${dash}"` : ''} data-ref="${esc(dataRef)}" data-status="${esc(status)}"${role ? ` data-role="${esc(role)}"` : ''}/>`
    );
  };

  const emitPath = (d, { color, lineWidth = 1.2, dash = '', dataRef, status, role }) => {
    draw.emit(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" stroke-linecap="square" stroke-linejoin="miter"${dash ? ` stroke-dasharray="${dash}"` : ''} data-ref="${esc(dataRef)}" data-status="${esc(status)}" data-role="${esc(role)}"/>`
    );
  };

  // ── 纸张与网格：给"图"一个画布边界，而不是白茫茫一片
  draw.layer('paper');
  draw.emit(stock.base);
  draw.layer('grid');
  for (let x = MARGIN.left; x <= width - MARGIN.right; x += 48) {
    draw.emit(`<line x1="${x}" y1="${MARGIN.top}" x2="${x}" y2="${height - 24}" stroke="${palette.mist}" stroke-width="0.4" opacity="0.10"/>`);
  }

  // ── 标题区
  const repoTitle = String(art.copy?.title ?? art.source?.title ?? '仓库结构');
  draw.layer('type');
  typeBlock(draw, 'REPO STRUCTURE', { x: MARGIN.left, y: MARGIN.top + 12, width: 260, size: 9, kind: 'sans', spacing: 1.6, fill: palette.mist, maxChars: 20 });
  typeBlock(draw, repoTitle, { x: MARGIN.left, y: MARGIN.top + 46, width: 620, size: 24, kind: 'title', weight: 600, maxChars: 30 });

  const subtitle = art.copy?.subtitle ?? '';
  if (subtitle) {
    typeBlock(draw, subtitle, { x: MARGIN.left, y: MARGIN.top + 70, width: 700, size: 11, kind: 'sans', fill: palette.tone, maxChars: 60 });
  }

  // ── 图例（右上）：这张图怎么读
  const legendX = width - MARGIN.right - 208;
  const legendY = MARGIN.top + 8;
  emitPath(`M${legendX} ${legendY + 5}H${legendX + 22}`, { color: palette.teal, lineWidth: 1.4, dataRef: 'legend-solid', status: 'supported', role: 'legend' });
  typeBlock(draw, '有 import 证据', { x: legendX + 28, y: legendY + 9, width: 96, size: 9.5, kind: 'sans', fill: palette.tone, maxChars: 12 });
  emitPath(`M${legendX} ${legendY + 23}H${legendX + 22}`, { color: palette.amber, lineWidth: 1.4, dash: '4 3', dataRef: 'legend-dashed', status: 'supported', role: 'legend' });
  typeBlock(draw, '关系未确认', { x: legendX + 28, y: legendY + 27, width: 96, size: 9.5, kind: 'sans', fill: palette.tone, maxChars: 12 });
  draw.emit(`<rect x="${legendX}" y="${legendY + 38}" width="22" height="5" fill="${palette.ink}" opacity="0.72"/>`);
  typeBlock(draw, '代码量占比', { x: legendX + 28, y: legendY + 45, width: 96, size: 9.5, kind: 'sans', fill: palette.tone, maxChars: 12 });

  // ── 分层带
  const areaTop = MARGIN.top + HEADER_H;
  const areaBottom = height - 56;
  const bandH = num((areaBottom - areaTop - BAND_GAP * (bands.length - 1)) / bands.length);
  const cardAreaLeft = MARGIN.left + LABEL_W;
  const cardAreaRight = width - MARGIN.right;
  const cardAreaWidth = cardAreaRight - cardAreaLeft;

  const position = new Map();
  const bandBoxes = [];

  bands.forEach((band, index) => {
    const top = areaTop + index * (bandH + BAND_GAP);
    draw.layer('env');
    // 层背景：交替极淡底色，避免 5 条带看起来一样重
    emitRect({
      x: MARGIN.left, y: top, w: width - MARGIN.left - MARGIN.right, h: bandH,
      fill: index % 2 === 0 ? palette.paper : '#F2F1EA',
      stroke: palette.mist, strokeWidth: 0.5, dataRef: band.id, status: 'supported', role: 'band'
    });

    draw.layer('type');
    typeBlock(draw, band.label ?? band.id, { x: MARGIN.left + 10, y: top + 22, width: LABEL_W - 8, size: 10, kind: 'sans', fill: palette.tone, maxChars: 4 });

    const bandNodes = band.nodes ?? [];
    const available = cardAreaWidth - CARD_GAP * (bandNodes.length - 1);
    const cardW = Math.max(132, Math.min(212, num(available / bandNodes.length)));
    const cardY = num(top + (bandH - CARD_H) / 2 + 4);

    bandNodes.forEach((nodeId, slot) => {
      const element = (art.view.elements ?? []).find(item => item.id === nodeId);
      if (!element) throw new Error(`分层引用了不存在的模块：${nodeId}`);
      const entity = entityById.get(element.ref) ?? {};
      const x = num(cardAreaLeft + slot * (cardW + CARD_GAP));
      const isUnknown = unknownSuffixes.has(String(entity.id ?? '').replace(/^ent-/u, ''));
      // 摘要只放一行：按卡片实际宽度换算能塞几个汉字，宁可截断也不让它压到下一行
      // 摘要放两行：先去掉"43 个文件，"这种和下方统计重复的前缀，
      // "平铺在模块根目录" 则完全没有信息量，直接不画
      const summaryRoom = Math.max(6, Math.floor((cardW - 20) / (8 * 1.06)));
      const rawSummary = typeof entity.summary === 'string' ? entity.summary.trim() : '';
      const stripped = rawSummary.replace(/^\d+\s*个文件[，,]\s*/u, '');
      const summary = /^平铺在模块根目录/u.test(stripped) ? '' : stripped;

      draw.layer('subject');
      emitRect({ x, y: cardY, w: cardW, h: CARD_H, fill: '#FFFFFF', stroke: palette.ink, strokeWidth: 0.9, radius: 3, dataRef: nodeId, status: scopeStatus(art, nodeId), role: 'node' });

      // 代码量条：长度 ∝ 全图最大模块，一眼看出谁最重。
      // 贴卡底最外沿，避免和统计文字同一行糊在一起（短条时尤其明显）。
      const ratio = (entity.lineCount ?? 0) / maxLines;
      const barW = Math.max(2, num((cardW - 20) * ratio));
      draw.emit(`<rect x="${num(x + 10)}" y="${num(cardY + CARD_H - 6)}" width="${barW}" height="2.5" rx="1.25" fill="${palette.ink}" opacity="0.7"/>`);

      // 没有摘要的模块（比如 docs、schema）不摆空行，名称与统计两行垂直居中，卡片才不像没画完
      const hasSummary = Boolean(summary);
      const nameY = num(cardY + (hasSummary ? 18 : CARD_H / 2 - 3));
      const statsY = num(cardY + (hasSummary ? CARD_H - 15 : CARD_H / 2 + 11));

      draw.layer('type');
      typeBlock(draw, String(entity.label ?? nodeId), { x: num(x + 10), y: nameY, width: num(cardW - 20), size: 11.5, kind: 'mono', fill: palette.ink, maxChars: 16 });
      if (hasSummary) {
        typeBlock(draw, summary, { x: num(x + 10), y: num(cardY + 33), width: num(cardW - 20), size: 8, kind: 'sans', fill: palette.tone, maxChars: summaryRoom * 2 });
      }
      typeBlock(draw, `${entity.fileCount ?? 0} 文件 · ${fmt(entity.lineCount ?? 0)} 行`, { x: num(x + 10), y: statsY, width: num(cardW - 18), size: 8.5, kind: 'sans', fill: palette.mist, maxChars: 22 });

      position.set(nodeId, { x, y: cardY, w: cardW, h: CARD_H, cx: num(x + cardW / 2), cy: num(cardY + CARD_H / 2) });
      scope.add({ id: nodeId, kind: 'node', bbox: [x, cardY, num(x + cardW), num(cardY + CARD_H)], lineStyle: isUnknown ? 'dashed' : 'solid' });
    });

    // 分层带是布局容器，不承载语义，因此不写进 scene.elements
    bandBoxes.push({ id: band.id, bbox: [MARGIN.left, num(top), num(width - MARGIN.right), num(top + bandH)] });
  });

  // ── 依赖：从下层模块往上/往下走正交折线，不穿过卡片
  const bandIndex = new Map(bands.map((band, index) => [band.id, index]));
  (art.view.edges ?? []).forEach(edge => {
    const relation = (art.relations ?? []).find(item => item.id === edge.ref);
    if (!relation) throw new Error(`依赖引用了不存在的 relation：${edge.ref}`);
    const fromNode = `node-${String(relation.from).replace(/^ent-/u, '')}`;
    const toNode = `node-${String(relation.to).replace(/^ent-/u, '')}`;
    const from = position.get(fromNode);
    const to = position.get(toNode);
    if (!from || !to) throw new Error(`依赖端点没有画出：${relation.id}`);

    const fromBand = bandIndex.get(bandOf(art, fromNode));
    const toBand = bandIndex.get(bandOf(art, toNode));
    const down = fromBand < toBand;
    const status = semanticStatus(art, relation.id);
    const color = status === 'supported' ? palette.teal : palette.amber;
    const dash = status === 'supported' ? '' : '4 3';

    // 竖向：从源卡的下沿/上沿出，落到目标卡的对侧；中间那层空隙里横移
    const startY = down ? num(from.y + from.h) : num(from.y);
    const endY = down ? num(to.y) : num(to.y + to.h);
    const midY = down ? num((startY + endY) / 2) : num((startY + endY) / 2);
    const d = `M${from.cx} ${startY}V${midY}H${to.cx}V${endY}`;
    draw.layer('prop');
    emitPath(d, { color, lineWidth: 1.3, dash, dataRef: edge.id, status, role: 'edge' });

    const head = down ? 5 : -5;
    draw.emit(
      `<path d="M${to.cx} ${endY}L${num(to.cx - 4)} ${num(endY - head)}L${num(to.cx + 4)} ${num(endY - head)}Z" fill="${color}" data-ref="${esc(edge.id)}" data-status="${esc(status)}" data-role="arrowhead"/>`
    );

    const left = Math.min(from.cx, to.cx);
    const right = Math.max(from.cx, to.cx);
    scope.add({
      id: edge.id,
      kind: 'edge',
      bbox: [num(left - 4), Math.min(startY, endY), num(right + 4), Math.max(startY, endY)],
      lineStyle: dash ? 'dashed' : 'solid',
      label: relation.label
    });
  });

  // ── 底部结论
  const claim = (art.claims ?? []).find(item => item.id === art.view.focus) ?? (art.claims ?? [])[0];
  draw.layer('type');
  draw.emit(`<line x1="${MARGIN.left}" y1="${height - 44}" x2="${width - MARGIN.right}" y2="${height - 44}" stroke="${palette.mist}" stroke-width="0.6"/>`);
  if (claim) {
    // 结论条按可用宽度换行，不用固定字数——数字和 ASCII 宽度不一样，硬切会在末尾剩一两个孤字
    typeBlock(draw, claim.text, { x: MARGIN.left, y: height - 22, width: width - MARGIN.left - MARGIN.right - 200, size: 10.5, kind: 'sans', fill: palette.ink, maxChars: 140 });
  }
  typeBlock(draw, `${nodes.length} 模块 · ${fmt(totalLines)} 行`, { x: width - MARGIN.right - 152, y: height - 22, width: 152, size: 8, kind: 'sans', fill: palette.mist, maxChars: 16 });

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

/**
 * 移动版：390×860。分层改成一行一模块，层名变成段标题，
 * 依赖关系改写成文字，不再硬塞折线。
 */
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

      draw.layer('subject');
      draw.emit(`<rect x="24" y="${y}" width="342" height="${rowH}" rx="3" fill="#FFFFFF" stroke="${palette.mist}" stroke-width="0.6" data-ref="${esc(nodeId)}" data-status="${esc(scopeStatus(art, nodeId))}" data-role="node"/>`);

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