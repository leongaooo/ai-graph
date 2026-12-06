# codebase-layers

仓库结构图，`layers` 图法。回答的问题是：**“这个仓库由哪几层、哪些模块、谁依赖谁、哪块最重？”**

## 这是跨仓库 demo

输入端不是手写素材，而是**码探 CodeDigger**（中文提问的仓库理解 Agent）对 `~/GitHub/ai-graph` 跑出的 `repomap.json` 快照。分工：

- CodeDigger：扫文件、算行数、按路径规则分模块、抽 import 关系，输出 `RepoMap`，并把它序列化成稳定文本当证据源。
- AI Graph：把 `RepoMap` 转成 VisualSpec v0.2，跑门禁、编译成桌面与移动两版 SVG，回答“某个模块的依据是什么”。

所以这份 spec 里的每一条 `sourceRefs` 都指向 `sources/repomap.json` 里的一行，不是指向仓库源码——图的事实边界等于索引的事实边界。

## 怎么复现

```bash
node tools/runtime/cli.mjs validate demos/codebase-layers/spec.json
node tools/runtime/cli.mjs compile demos/codebase-layers/spec.json out/demos/codebase-layers both
node tools/runtime/cli.mjs query demos/codebase-layers/spec.json \
  out/demos/codebase-layers/repo-layers-ai-graph.scene.json node_evidence ent-eval
```

重新生成 spec（需要 CodeDigger 仓库和已构建的 dist）：

```bash
cd ../codedigger && npm run build
node --experimental-sqlite dist/cli/index.js visual \
  --repo ~/GitHub/ai-graph \
  --out-dir ~/GitHub/ai-graph/demos/codebase-layers \
  --map-uri sources/repomap.json
```

`--map-uri` 让 spec 里写相对路径 `sources/repomap.json`，而不是绑死本机绝对路径。重新生成后 `sourceSha256` 会跟着变，这是预期的。

## 图上有什么

- 11 个模块，按 `app / core / base / asset / docs / other` 分 5 带；模块卡三行：名称、摘要、文件数与行数，卡底量条长度正比于全图最大模块行数。
- 2 条依赖边（`demos → tools`、`eval → tools`），均来自 import 证据，走实线折线 + 三角箭头，跨层时穿过层间隙。
- 13 个可见元素，14 个 locator。
- 主结论：`eval` 体量最大（68 文件 / 29277 行），依赖边集中在 `demos`、`tools`、`eval`。
- 条件性结论：`eval` 一个模块占全图 57% 的代码行——所以这张图的“重心”其实是 `eval`，读结构时要留意它压过了其他所有模块。

## 已知边界

- **依赖边稀疏**：只有 2 条。CodeDigger 目前按目录级 import 汇总，`eval → tools` 这种“内部相对引用”能抽到，但跨包的工具函数复用抽不全。边少不等于耦合松，是抽取能力还不够。
- **构建产物目录**：`out/` 这类目录在索引层会被当成模块（生成 `--out` 条目），当前靠 spec 生成侧的 `BUILD_DIRS` 挡掉。索引层本身未修，所以 `stats.files`（203）比实际源码文件数偏大。
- **模块数上限 12**：超出部分不进图。当前 11 个模块已接近上限，更大的仓库需要先做分组聚合，否则图会被切掉尾巴。
- **快照会过期**：`sources/repomap.json` 固定在 ai-graph `d1db156` 这个时刻。仓库继续演进后图就不代表最新结构，要重新生成。