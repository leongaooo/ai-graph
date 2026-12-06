import { compileSpec } from './compile.mjs';
import { querySpec } from './query.mjs';
import { validateSpec } from './validate.mjs';

const [command, ...args] = process.argv.slice(2);

const usage = `用法：
  node tools/runtime/cli.mjs validate <spec.json>
  node tools/runtime/cli.mjs compile <spec.json> [outDir] [both|desktop|mobile]
  node tools/runtime/cli.mjs query <spec.json> <scene.json> <type> [ref|id|text]
  node tools/runtime/cli.mjs stage <spec.json> <out.html> [desktop|mobile|gl|section]
`;

if (!command || command === '--help' || command === '-h') {
  console.error(usage);
  process.exit(command ? 0 : 2);
}

if (command === 'stage') {
  const specPath = args[0];
  const outPath = args[1];
  if (!specPath || !outPath) {
    console.error(usage);
    process.exit(2);
  }
  const { readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { dirname, resolve } = await import('node:path');
  const { buildStageHtml, readStageData } = await import('../lib/stage.mjs');
  const spec = JSON.parse(readFileSync(resolve(specPath), 'utf8'));
  const data = readStageData(spec);
  const target = resolve(outPath);
  mkdirSync(dirname(target), { recursive: true });
  const profile = ['mobile', 'gl', 'section'].includes(args[2]) ? args[2] : 'desktop';
  if (profile === 'gl') {
    const { buildStageGlHtml } = await import('../lib/stage-gl.mjs');
    writeFileSync(target, buildStageGlHtml(spec));
  } else if (profile === 'section') {
    const { buildStageSectionHtml } = await import('../lib/stage-section.mjs');
    writeFileSync(target, buildStageSectionHtml(spec));
  } else {
    writeFileSync(target, buildStageHtml(spec, { profile }));
  }
  console.log(JSON.stringify({ ok: true, out: target, profile, headline: data.headline, bars: data.bars.length }, null, 2));
  process.exit(0);
}

if (command === 'validate') {
  const specPath = args[0];
  if (!specPath) {
    console.error(usage);
    process.exit(2);
  }
  const result = validateSpec({ specPath });
  console.log(JSON.stringify({
    ok: result.ok,
    specId: result.specId,
    source: result.source,
    checks: result.checks,
    summary: result.summary,
    diagnostics: result.diagnostics,
    warnings: result.warnings
  }, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === 'compile') {
  const specPath = args[0];
  if (!specPath) {
    console.error(usage);
    process.exit(2);
  }
  const outDir = args[1] ?? 'out';
  const profile = args[2] ?? 'both';
  const result = compileSpec({ specPath, outDir, profile });
  const artifacts = result.artifacts
    ? Object.fromEntries(Object.entries(result.artifacts).map(([key, value]) => [key, {
      svg: value.svg,
      scene: value.scene,
      report: value.report,
      hash: value.hash,
      elementCount: value.elementCount,
      textOverflow: value.textOverflow,
      maxContentY: value.maxContentY
    }]))
    : undefined;
  console.log(JSON.stringify({
    ok: result.ok,
    specId: result.specId,
    grammar: result.grammar,
    source: result.source,
    artifacts,
    hashes: result.hashes,
    evidenceCounts: result.evidenceIndex
      ? { desktop: result.evidenceIndex.desktop.length, mobile: result.evidenceIndex.mobile.length }
      : undefined,
    diagnostics: result.diagnostics,
    warnings: result.warnings
  }, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (command === 'query') {
  const specPath = args[0];
  const scenePath = args[1];
  const type = args[2] ?? 'main_path';
  const value = args[3];
  if (!specPath) {
    console.error(usage);
    process.exit(2);
  }
  const query = { type };
  if (type === 'node_evidence') query.ref = value;
  if (type === 'reachable') query.from = value;
  if (type === 'element') query.id = value;
  if (type === 'acceptance') query.id = value;
  if (type === 'search') query.text = value;
  const result = querySpec({ specPath, scenePath, query });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

console.error(`未知命令：${command}\n${usage}`);
process.exit(2);
