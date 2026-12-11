# 图书馆展签安全发布台

用 React 19 + TypeScript + Vite 构建的图书馆展签安全发布台（纯静态站点，`dist/` 可直接托管）。
馆员在发布台逐份审阅来稿、审定并签下展签；公众侧只看到经过安全转换的公开内容。

本仓库包含两条已落地的业务线：

1. **文字展签审定**（首版交付）：6 份合成文字来稿的白名单过筛、内部备注剔除、
   收紧规则复核、审定/发布/重开持久化与计量（`npm run verify`）。
2. **安全表格**（本次新增）：把来稿中“时间地点排成表格、内部行注明工作人员安排”的
   六张合成时间表做成安全表格工作台。内部行及其文字整行移除；跨越被删行的公开单元格
   按留下的公开行重表达跨行；起点在内部行的跨行格文字绝不经后续公开行带出；
   保留题注、表头跨列/跨行关系与可读单元格对齐；原稿的其他属性与附带交互一律排除。
   支持逐张预览、签下展签、重开核对，以及签出**可单独打开的独立公开摘页**
   （单段 / 连续相邻片段选择、改表头、重签、完整自包含 `.html` 文件）。

---

## 一、安全表格的转换口径

核心实现：`src/core/tableEngine.ts`（纯数据变换 + 受控 DOM 渲染），样本数据：
`src/data/tableSheets.ts`（六张表，结构与本题复现附件 `fixture.zip` 中
`public/tables/app.js` 的六张样本一一对应）。

样本 T1–T5 的关键结构（以“展签 N”为例）：

- 表头行：`项目`（1×1）＋ `时段与地点`（**colSpan=2**，覆盖“时间/地点”两个物理列）；
- 公开活动行：`展签 N`（**rowSpan=3**）｜`10:00`｜`东厅`；
- 内部行：`内部：序号 4`（**rowSpan=2，起点就是内部行**，跨度伸进下一行的时间列槽位）
  ｜`内部：记录`；
- 公开行：`西厅`（原网格中落在**地点列**）；
- 公开行：`下一场`｜`14:00`｜`一楼`；
- T6 为“整表正文均为馆内安排”的**无公开行**标本（对应附件朴素页对第 6 张的
  “没有公开行”短路；本工程由引擎按 `internal` 标记真实导出空公开表）。

转换规则：

1. **只解释表格语义**：`cols/rows` 按标准 HTML 表格网格算法放置（跨行/跨列占槽、
   后续格流入首个空位）；来稿携带的 `style / data-* / on* / data-submission` 等
   非语义属性与任何附带交互不参与解释、不复制到公开 DOM。
2. **内部行整行移除**：`internal` 行的所有单元格文字进入移除清单，绝不进入公开模型。
3. **公开跨行格按剩余公开行表达**：起点在公开/表头行的跨行格保留，其 `rowSpan`
   重算为原跨度区间内仍保留的行数。`展签 N` 原跨 3 行（公开行＋内部行＋公开行），
   删除内部行后投影为 **rowSpan=2**，继续统领 `10:00/东厅` 与 `西厅` 两段。
4. **内部起点跨行格整格丢弃**：`内部：序号 4` 起点在内部行，即使其跨度在原网格
   伸进了 `西厅` 行的时间槽，也整格删除、文字不带出；投影网格对应槽位补为空单元格，
   使 `西厅` 仍精确对齐**地点列**（与 `东厅/一楼` 同列），而不是被错误挤到时间列。
5. **关系完整保留**：题注（`展厅时间表 v1/v2`）、表头（含 colSpan）、每个公开格的
   列归属与跨行关系都在干净的 `<table>/<caption>/<thead>/<tbody>/<th>/<td>` 中呈现；
   公开节点只带由本应用生成的 `colspan/rowspan/scope/class`，无任何来稿属性。
6. **同一口径**：馆员侧“安全表格预览”、下方“公众展开”使用同一个模型与同一个渲染函数；
   签下的展签保存当时的安全 HTML 快照，重开后从 localStorage 恢复展开。

引擎内置 6 项边界自检（`window.__tableDesk().selfCheck`），验收脚本逐条断言。

---

## 二、页面与操作入口

### 主发布台（React 应用）

- 打开 `http://127.0.0.1:4173/`（开发 `npm run dev` 为 `http://127.0.0.1:5173/`）。
- 顶部页签切换 **“文字展签审定”**（首版功能，默认）与 **“安全表格（时间地点表）”**；
  也可直接访问 `http://127.0.0.1:4173/#tables` 冷开直达表格页签。
- 表格区从上到下：
  1. 工具栏：材料下拉 `#which`（展签 1–6）、`#change` 切换新版（题注 v1↔v2）、
     `#save` 签下公开表格；`#status` 显示当前材料/修订/访问单元格数；
  2. 左栏**原稿表格（馆员视图）**：内部行粉色高亮并标注“内部行 ·”，可展开查看
     含被排除属性/事件的原始 HTML 源码（`#table-source`，仅以文本展示）；
  3. 右栏**安全表格预览** `#result`：公开口径的干净表格；T6 显示“没有公开行”；
     `#receipt` 输出与附件兼容的签名收据 JSON；
  4. **公众展开** `#table-public-view`：同引擎同口径；`#table-sign-list` 列出已签展签，
     点“展开签本”查看持久化快照 `#table-signed-view`；
  5. **独立公开摘页**区：
     - 每个片段卡片有 `[data-seg-single]`“选此段”按钮（取单段）；
     - `#range-start / #range-end` 选择起止片段后点 `#range-apply`，连续选取相邻片段
       （默认即跨越内部行的 `seg-0`（10:00/东厅）＋`seg-1`（西厅））；
     - `#header-editor` 中可改表头（输入框 id 为 `header-input-<表头格id>`，
       如 `#header-input-c-0-1` 对应“时段与地点”），改动实时重建摘页预览；
     - `#excerpt-sign` 签出独立摘页（生成完整自包含 HTML 并持久化）；
     - 摘页卡片提供“单独打开”（`excerpt.html?id=<id>`）、“下载 .html”、
       “用当前表头重签”（`[data-excerpt-resign]`，生成带 `resignedFrom` 的新记录，
       原快照不变）；
     - `#excerpt-preview` 中表格带 `data-excerpt-ready="true"` 作为就绪信号；
  6. **处理计量与实际访问单元格** `#table-metrics`：冷开/切表/切新版/摘页耗时、
     访问/保留/移除格数，以及 `#cell-log` 逐格日志（原稿行、格序、原文、cols×rows、
     原网格位、判定、投影跨度）。

### 独立 `/tables/` 页面

多页构建入口 `tables/index.html` → 构建产物 `dist/tables/index.html`，
由 `src/tablePage.ts` 挂载同一个 `TableWorkbench` 控制器，保留复现附件的元素契约
（`#which / #change / #save / #status / #result / #receipt` 与
`window.fixtureState()`），并具备全部安全表格与摘页能力。Docker/nginx 与
`vite preview` 均直接服务该目录。

### 独立摘页 `/excerpt.html`

构建产物 `dist/excerpt.html`（`src/excerptEntry.ts`）：按 `?id=<摘页编号>` 从
localStorage 读取签出时保存的**完整 HTML 文档**并原样呈现，与“下载 .html”、
验收落盘的文件字节一致。场外使用以签出的 `.html` 文件为准：内联样式、无脚本、
无外部资源，可直接 `file://` 打开。

### 自动化只读出口

- `window.__tableDesk()`：返回 `{ current, edition, ms, reads, kept, selection,
  timings, headerOverrides, signs, excerpts, lastRun, model, forbidden, selfCheck }`；
  `model.accessLog` 即每张表实际访问的单元格及判定，`excerpts[].metrics` 记录每份
  摘页处理的原表单元格数、保留表头与文件字节。
- `window.fixtureState()`：附件同名兼容出口（`{current, edition, ms, reads, kept, …}`）。
- 文字台仍保留 `window.__deskState()`。

---

## 三、本地启动

要求 Node 22（仓库在 Node 22.14.0 / npm 10.9.2 下验证；Playwright 1.65.1 与
缓存的 Chromium 1255 已在验证环境就绪）。

```bash
npm ci            # 安装依赖（npm 源已配置为 npmmirror）
npm run dev       # 开发服务器 http://127.0.0.1:5173
npm run build     # tsc --noEmit 类型检查 + vite 多页构建到 dist/
npm run preview   # 托管构建产物 http://127.0.0.1:4173
```

构建产物包含三个页面入口：`dist/index.html`（发布台）、
`dist/tables/index.html`（独立表格页）、`dist/excerpt.html`（摘页入口），
资源全部使用相对路径。

### Docker 一键启动

```bash
docker compose up --build
# 打开 http://localhost:8080 ，容器内 nginx 直接服务 dist/
```

多阶段 `Dockerfile`：Node 22-alpine 构建（镜像内设置
`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，因为镜像只托管静态产物，验收在带 Chromium
的环境运行）→ nginx 1.27-alpine 托管；`nginx.conf` 显式处理 `/tables/` 目录与
`/excerpt.html`。也可把 `dist/` 放到任意静态服务器/对象存储。

> 说明：本次验证容器内没有 docker CLI / daemon，因此未实际执行 `docker compose build`；
> 镜像内的核心步骤 `npm run build` 已在同一 Node 版本下实际跑通，Compose/nginx
> 配置随仓库交付。

### 测试账号

本应用是**纯前端静态应用**，无登录、无后端、无账号体系；文字审定状态、表格签本、
摘页记录与计量都保存在浏览器 `localStorage`（键：`library-label-desk:v1`、
`library-table-desk:v1`、附件兼容收据 `approved-table`）。无需任何测试账号，打开即用；
页面上的“重置”只清空文字台状态，表格数据可在浏览器站点数据中清除。

---

## 四、验证方式与本轮实际结论

### 自动化验收

```bash
npm run build
npm run verify          # 文字展签两轮 + 收紧复核（scripts/verify.mjs，860×680 Chromium）
npm run verify:tables  # 安全表格专项（scripts/verify-tables.mjs，860×680 Chromium + CDP 四倍 CPU 降速）
# 或：npm run verify:all（先分别构建/运行两套）
```

`scripts/verify-tables.mjs` 自动起 `vite preview`，按任务书组织四个会话：

- **A 冷开只看第一张表**：清存储后重载，从导航到 `#result` 出现正确 T1 计时；
  记录 11 个实际访问单元格的逐格判定与引擎 6 项自检；几何断言
  “展签1 rowSpan=2、表头 colSpan=2、西厅与东厅同 x（地点列）、西厅行空时间槽
  与 10:00 同列”，并审计公开表属性白名单与零内部残留；随后关闭浏览器。
- **B 另一次冷开连续看同批六张**：逐张切换计时（阈值 600ms）并记录每张访问日志；
  T2–T5 复核同样的跨行/列边界，T6 断言无公开行（9 个正文格移除、2 表头保留、
  界面“没有公开行”且无表格）；回 T1（27ms）→ 点“切换新版”到 v2（59ms）；
  签下 T1-v2、校验 `approved-table` 收据；刷新后核对签本 id/快照/列表/公众展开持久。
- **C 摘页**：单段 `seg-0` → 连续相邻 `seg-0+seg-1` → 改表头
  `时段与地点 → 时间·地点` → 对首份重签；每次选定到就绪预览挂钟 ≤600ms；
  记录处理原表单元格数（5 → 6）、保留表头、完整文件字节并与落盘文件比对；
  校验 `excerpt.html?id=` 路由；再把三份摘页写入 `test-results/`，
  用**全新上下文（无 localStorage）的 `file://`** 逐一打开，断言可读、
  零内部残留、无 `<script>`/外链、无隐藏行、行数等于选择片段数、属性干净。
- **D `/tables/` 契约页**：`fixtureState` 字段、T6 空态、切新版、签名收据与
  `approved-table` 写入、零页面错误。

报告：`test-results/table-verify-report.json`；截图：
`test-results/table-cold-t1.png`、`table-batch-reopen.png`、`table-excerpt.png`、
`tables-page.png`、`excerpt-file-first-single.png`、
`excerpt-file-adjacent-range.png`、`excerpt-file-resigned.png`；
落盘摘页：`test-results/excerpt-single.html`、`excerpt-range.html`、
`excerpt-resigned.html`。

### 2026-12-11 本机实跑结果（机器相关，数值会波动；以报告 JSON 为准）

`npm run verify:tables` 退出码 0，报告 `pass=true, failures=0`。全程 CDP
`Emulation.setCPUThrottlingRate=4`、视口 860×680：

| 验收项 | 阈值/预期 | 实测 | 结果 |
| --- | --- | --- | --- |
| A 冷开第一张表正确出现 | ≤ 600 ms | 挂钟 126 ms（引擎埋点 0.80 ms） | 通过 |
| A 第一张实际访问单元格 | 11 个 | 11（7 公开数据格保留 + 2 表头 + 2 内部起点格移除） | 通过 |
| A 引擎边界自检 | 6/6 | 6/6（rs 重投影=2、西厅 col=2、内部起点格丢弃、T6 无公开行等） | 通过 |
| B 第二轮冷开首表 | ≤ 600 ms | 131 ms | 通过 |
| B 连续切换 T2–T6 | 每份 ≤ 600 ms | 67 / 29 / 27 / 28 / 25 ms（最大 67） | 通过 |
| B 回第一张 / 切新版 v2 | 各 ≤ 600 ms | 27 ms / 59 ms | 通过 |
| B T6 无公开行 | 不渲染表格、无正文 | segments=0，dropped=9，kept=2，界面“没有公开行” | 通过 |
| B 签下 + 刷新重开 | 快照/id/选择持久 | sign-T1-v2-* 刷新后 id 一致，签本展开含 v2/西厅且无内部词 | 通过 |
| C 首份单段摘页（seg-0） | 选定→预览 ≤ 600 ms | 59 ms；处理原表单元格 **5**；表头 `项目 / 时段与地点`；文件 **1942** 字节（落盘一致） | 通过 |
| C 连续相邻摘页（seg-0+seg-1） | 选定→预览 ≤ 600 ms | 59 ms；处理原表单元格 **6**（多来源格“西厅”）；同表头；文件 **2007** 字节 | 通过 |
| C 改表头后重签首份 | 操作 ≤ 600 ms | 52 ms；新表头 `项目 / 时间·地点`；含 `<th colspan="2">时间·地点</th>`；旧快照不变；文件 **1941** 字节 | 通过 |
| C `excerpt.html?id=` 路由 | 独立可读、零残留 | 新表头 + 展签1/10:00/东厅可读，无内部词、无页面错误 | 通过 |
| C2 三份摘页 `file://` 全新上下文打开 | 可读/零残留/无脚本外链/无隐藏行 | 打开挂钟 125/136/149 ms；全部检查通过；HTTP 请求 0 | 通过 |
| D `/tables/` 契约页 | fixtureState 与签名收据 | reads=11/kept=9；切新版 48 ms；收据含 current/edition/signId；零页面错误 | 通过 |
| 主会话跨站请求 | 0 | 0 | 通过 |

文字展签套件 `npm run verify` 在本次集成后同样复跑通过（退出码 0，
`test-results/verify-report.json` 为最新结果）：第一轮冷开首份 66 ms、过筛
1 份/368 字节；第二轮冷开首份 125 ms、逐份切换最大 28 ms、会话内重处理 12 份次
/3934 字节；收紧更新挂钟 41 ms、复核 6 份；公开节点白名单 + 零属性 + 无内部泄漏、
零跨站请求、发布快照重开持久等全部断言通过。

`npm run build`（含 `tsc --noEmit`）通过，产出主站、`/tables/`、`/excerpt.html`
三个入口。

---

## 五、目录结构

```
index.html                 主发布台入口（React）
excerpt.html               独立摘页入口（按 id 读取签出的完整 HTML）
tables/index.html          独立安全表格页（附件契约元素 + 同一工作台控制器）
vite.config.ts             相对 base + 三页 rollup 输入
src/
  App.tsx                  发布台外壳：文字台/表格台页签、文字审定流与 __deskState
  components/TableDesk.tsx React 挂载壳（命令式挂载 TableWorkbench）
  tablePage.ts             /tables/ 页面入口
  excerptEntry.ts          /excerpt.html 入口
  core/
    tableSheets 数据在 data/tableSheets.ts
    tableEngine.ts         网格放置/内部行剔除/跨行重投影/片段/摘页文档/自检
    tableWorkbench.ts      表格工作台控制器（UI、事件、计量、__tableDesk/fixtureState）
    tableStore.ts          表格签本/摘页/状态 localStorage 与附件兼容收据
    sanitizer.ts           文字来稿白名单过筛器（首版）
    staffView.ts           文字原稿馆员视图（首版）
    storage.ts             文字台 localStorage（首版）
  data/labels.ts           6 份文字展签样本与收紧规则（首版）
  style.css                全部样式（含表格工作台与摘页预览样式）
scripts/
  verify.mjs               文字展签 860×680 Chromium 两轮验收
  verify-tables.mjs        安全表格 + 摘页专项验收（4x CPU 降速，本文件数据来源）
Dockerfile / nginx.conf / docker-compose.yml   静态容器化（含 /tables/、/excerpt.html）
test-results/              验收报告 JSON、截图与落盘摘页 HTML（git 忽略，运行产物）
```

样本中的内部词句（台布、借展编号、工作人员安排、`内部：序号 4` 等）均为虚构，
仅用于验证安全剔除效果；摘页与公开表格中不应出现任何这类内容。
