/**
 * 安全表格引擎（框架无关、纯数据变换 + 受控 DOM 渲染）。
 *
 * 语义口径（与题目要求逐条对应）：
 * 1. 原稿的 cols/rows 只按标准 HTML 表格网格含义解释：先按浏览器表格算法把
 *    每个单元格放进二维网格（跨行/跨列占用槽位，后续单元格流入首个空位）。
 *    来稿上的 style、data-*、on* 等其他属性与附带交互不参与任何解释，也不复制。
 * 2. internal 行整行移除，行内文字全部不进入公开模型。
 * 3. 起点位于公开/表头行的跨行单元格保留，其 rowSpan 按“移除内部行后剩下的
 *    公开行”重新投影（跨过几条被删内部行就减去几条），即按留下的公开行表达。
 * 4. 起点位于内部行的跨行单元格整格丢弃：即使它的跨度在原网格里伸进了后续
 *    公开行的槽位，其文字也不会经这些公开行带出（投影网格对应槽位留空）。
 * 5. 列坐标沿用原网格：被内部跨行格挤到“地点列”的公开单元格（如 `西厅`）
 *    在安全表中仍对齐地点列，表头 `时段与地点` 的跨列关系保持可读。
 * 6. 公开表格只新建 th/td/caption，仅携带 colspan/rowspan/scope 这类由我们
 *    按表格语义生成的属性；题注、表头与单元格关系完整保留。
 */
import { byteLength } from './sanitizer';
import { TABLE_SHEETS, type TableSheet } from '../data/tableSheets';

/* ---------------------------------- 类型 ---------------------------------- */

export type CellDecision =
  | 'keep-header'
  | 'keep-data'
  | 'drop-internal-origin';

export interface AccessEntry {
  /** 原稿行号（0 起） */
  lineIndex: number;
  /** 该行内单元格序号（0 起） */
  cellIndex: number;
  text: string;
  cols: number;
  rows: number;
  lineHeading: boolean;
  lineInternal: boolean;
  /** 标准网格放置后的起点 */
  gridRow: number;
  gridCol: number;
  decision: CellDecision;
  /** 保留时投影后的跨度数 */
  projectedRowSpan: number | null;
  projectedColSpan: number | null;
  /** 保留后在安全模型中的单元格 id */
  keptCellId: string | null;
}

export interface SecureCell {
  id: string;
  role: 'header' | 'data';
  text: string;
  /** 安全网格中的起点（绝对行号，含表头行）与列号 */
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  originLine: number;
  originCell: number;
  originInternal: boolean;
}

export type GridSlot =
  | { type: 'origin'; cell: SecureCell }
  | { type: 'cover'; cellId: string }
  | { type: 'hole' };

export interface SegmentCellView {
  /** 物理列号 */
  col: number;
  /** 该段在该列可见的公开文字；原网格槽位被内部跨行格占用且已随内部格删除时为 null */
  text: string | null;
  /** 文字来源单元格 id（跨行延续时指起点单元格）；空槽为 null */
  cellId: string | null;
  /** 是否由上方跨行单元格延续显示 */
  spanned: boolean;
}

export interface TableSegment {
  /** 稳定片段 id：seg-<body 序号> */
  id: string;
  bodyIndex: number;
  /** 在安全网格中的绝对行号 */
  gridRow: number;
  /** 对应的原稿行号 */
  originLine: number;
  cells: SegmentCellView[];
}

export interface TableModelStats {
  sourceLines: number;
  sourceCells: number;
  internalLinesRemoved: number;
  keptCells: number;
  droppedCells: number;
  projectedBodyRows: number;
}

export interface SecureTableModel {
  sheetId: string;
  sheetName: string;
  edition: number;
  caption: string;
  columnCount: number;
  /** 安全网格中属于表头的绝对行号集合 */
  headerRows: number[];
  grid: GridSlot[][];
  cells: SecureCell[];
  segments: TableSegment[];
  hasPublicRows: boolean;
  accessLog: AccessEntry[];
  stats: TableModelStats;
  /** 被移除的内部文字（仅供审计/馆员核对，绝不进入公开 HTML） */
  removedInternalTexts: string[];
}

export interface ExcerptMetrics {
  segmentIds: string[];
  /** 摘页保留的表头单元格文字（应用改表头覆盖后，按 DOM 顺序） */
  headers: string[];
  headerCellIds: string[];
  /** 摘页实际承载的原表单元格 id（表头 + 入选片段解析到的来源格，去重） */
  processedCellIds: string[];
  /** 上述数量： selection-scoped 的“实际处理原表单元格数” */
  processedSourceCells: number;
  /** 引擎为保证跨行边界而整表访问过的源单元格数（= accessLog.length） */
  visitedSourceCells: number;
  buildMs: number;
}

export interface ExcerptDraft {
  tableHtml: string;
  documentHtml: string;
  fileBytes: number;
  metrics: ExcerptMetrics;
}

/* -------------------------------- 网格放置 -------------------------------- */

interface PlacedSeed {
  lineIndex: number;
  cellIndex: number;
  text: string;
  cols: number;
  rows: number;
  heading: boolean;
  internal: boolean;
  startRow: number;
  startCol: number;
}

/** 与浏览器表格算法一致的初始网格放置：逐行逐格找首个未占用列 */
function placeManuscript(sheet: TableSheet): { placements: PlacedSeed[]; columnCount: number } {
  const occupied = new Set<string>();
  const placements: PlacedSeed[] = [];
  let columnCount = 0;

  sheet.lines.forEach((line, r) => {
    line.cells.forEach((seed, ci) => {
      let c = 0;
      while (occupied.has(`${r}:${c}`)) c += 1;
      const startCol = c;
      const rowSpan = Math.max(1, seed.rows);
      const colSpan = Math.max(1, seed.cols);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied.add(`${r + dr}:${startCol + dc}`);
          columnCount = Math.max(columnCount, startCol + dc + 1);
        }
      }
      placements.push({
        lineIndex: r,
        cellIndex: ci,
        text: seed.text,
        cols: colSpan,
        rows: rowSpan,
        heading: Boolean(line.heading),
        internal: Boolean(line.internal),
        startRow: r,
        startCol,
      });
    });
  });

  return { placements, columnCount: Math.max(columnCount, 1) };
}

/* -------------------------------- 安全建模 -------------------------------- */

const cellId = (lineIndex: number, cellIndex: number): string => `c-${lineIndex}-${cellIndex}`;

export function buildSecureModel(sheet: TableSheet, edition: number): SecureTableModel {
  const { placements, columnCount } = placeManuscript(sheet);

  // 保留行（非内部）到安全网格行号的映射；表头行按原顺序排在最前
  const keptOldRows: number[] = [];
  sheet.lines.forEach((line, r) => {
    if (!line.internal) keptOldRows.push(r);
  });
  const newRowOfOld = new Map<number, number>();
  keptOldRows.forEach((oldR, newR) => newRowOfOld.set(oldR, newR));

  const rowCount = keptOldRows.length;
  const grid: GridSlot[][] = Array.from({ length: rowCount }, () =>
    Array.from({ length: columnCount }, () => ({ type: 'hole' as const })),
  );

  const cells: SecureCell[] = [];
  const accessLog: AccessEntry[] = [];
  const removedInternalTexts: string[] = [];
  let internalLinesRemoved = 0;
  let droppedCells = 0;

  sheet.lines.forEach((line) => {
    if (line.internal) internalLinesRemoved += 1;
  });

  for (const p of placements) {
    const id = cellId(p.lineIndex, p.cellIndex);
    if (p.internal) {
      // 规则 3/4：起点（乃至整行）是内部行的单元格整格丢弃，文字不带出
      droppedCells += 1;
      removedInternalTexts.push(p.text);
      accessLog.push({
        lineIndex: p.lineIndex,
        cellIndex: p.cellIndex,
        text: p.text,
        cols: p.cols,
        rows: p.rows,
        lineHeading: p.heading,
        lineInternal: true,
        gridRow: p.startRow,
        gridCol: p.startCol,
        decision: 'drop-internal-origin',
        projectedRowSpan: null,
        projectedColSpan: null,
        keptCellId: null,
      });
      continue;
    }

    // 规则 2：跨行跨度只统计仍保留的原稿行 → 按留下的公开行重新表达
    const spanEndOld = p.startRow + p.rows - 1;
    let projectedRowSpan = 0;
    for (let oldR = p.startRow; oldR <= spanEndOld; oldR += 1) {
      if (newRowOfOld.has(oldR)) projectedRowSpan += 1;
    }
    projectedRowSpan = Math.max(1, projectedRowSpan);
    const newRow = newRowOfOld.get(p.startRow)!;
    const newCol = p.startCol; // 列不做删除，原列关系保留

    const secureCell: SecureCell = {
      id,
      role: p.heading ? 'header' : 'data',
      text: p.text,
      row: newRow,
      col: newCol,
      rowSpan: projectedRowSpan,
      colSpan: p.cols,
      originLine: p.lineIndex,
      originCell: p.cellIndex,
      originInternal: false,
    };
    cells.push(secureCell);

    for (let dr = 0; dr < projectedRowSpan; dr += 1) {
      for (let dc = 0; dc < p.cols; dc += 1) {
        const r = newRow + dr;
        const c = newCol + dc;
        if (dr === 0 && dc === 0) {
          grid[r][c] = { type: 'origin', cell: secureCell };
        } else {
          grid[r][c] = { type: 'cover', cellId: id };
        }
      }
    }

    accessLog.push({
      lineIndex: p.lineIndex,
      cellIndex: p.cellIndex,
      text: p.text,
      cols: p.cols,
      rows: p.rows,
      lineHeading: p.heading,
      lineInternal: false,
      gridRow: p.startRow,
      gridCol: p.startCol,
      decision: p.heading ? 'keep-header' : 'keep-data',
      projectedRowSpan,
      projectedColSpan: p.cols,
      keptCellId: id,
    });
  }

  const headerRows = keptOldRows
    .map((oldR, newR) => ({ oldR, newR, heading: Boolean(sheet.lines[oldR].heading) }))
    .filter((x) => x.heading)
    .map((x) => x.newR);

  // 片段 = 安全网格中的每个正文行；逐列解析可见文字（含跨行延续）
  const cellById = new Map(cells.map((c) => [c.id, c]));
  const segments: TableSegment[] = [];
  let bodyIndex = 0;
  keptOldRows.forEach((oldR, newR) => {
    if (sheet.lines[oldR].heading) return;
    const view: SegmentCellView[] = [];
    for (let c = 0; c < columnCount; c += 1) {
      const slot = grid[newR][c];
      if (slot.type === 'origin') {
        view.push({ col: c, text: slot.cell.text, cellId: slot.cell.id, spanned: false });
      } else if (slot.type === 'cover') {
        const owner = cellById.get(slot.cellId);
        view.push({
          col: c,
          text: owner ? owner.text : null,
          cellId: slot.cellId,
          spanned: true,
        });
      } else {
        view.push({ col: c, text: null, cellId: null, spanned: false });
      }
    }
    segments.push({ id: `seg-${bodyIndex}`, bodyIndex, gridRow: newR, originLine: oldR, cells: view });
    bodyIndex += 1;
  });

  return {
    sheetId: sheet.id,
    sheetName: sheet.name,
    edition,
    caption: `${sheet.captionBase} v${edition}`,
    columnCount,
    headerRows,
    grid,
    cells,
    segments,
    hasPublicRows: segments.length > 0,
    accessLog,
    stats: {
      sourceLines: sheet.lines.length,
      sourceCells: placements.length,
      internalLinesRemoved,
      keptCells: cells.length,
      droppedCells,
      projectedBodyRows: segments.length,
    },
    removedInternalTexts: Array.from(new Set(removedInternalTexts)),
  };
}

/* -------------------------------- DOM 渲染 -------------------------------- */

export interface RenderOptions {
  /** 按 SecureCell.id 覆盖表头文字（馆员“改表头”只影响摘页/签本口径） */
  headerOverrides?: Record<string, string>;
}

function cellText(cell: SecureCell, overrides?: Record<string, string>): string {
  if (cell.role === 'header' && overrides && Object.prototype.hasOwnProperty.call(overrides, cell.id)) {
    return overrides[cell.id] ?? cell.text;
  }
  return cell.text;
}

/** 把安全模型渲染为干净 table 元素（无任何来稿属性） */
export function renderSecureTable(model: SecureTableModel, options: RenderOptions = {}): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'secure-table'; // 仅本应用样式钩子；不继承任何来稿 class
  const caption = document.createElement('caption');
  caption.textContent = model.caption;
  table.appendChild(caption);

  const thead = document.createElement('thead');
  const tbody = document.createElement('tbody');
  const headerSet = new Set(model.headerRows);

  model.grid.forEach((rowSlots, r) => {
    const tr = document.createElement('tr');
    const isHeader = headerSet.has(r);
    rowSlots.forEach((slot) => {
      if (slot.type === 'cover') return; // 被跨行单元格覆盖
      if (slot.type === 'hole') {
        // 网格空位补空单元格，保证后续公开格仍落在正确列（如 `西厅` 对齐地点列）
        tr.appendChild(document.createElement(isHeader ? 'th' : 'td'));
        return;
      }
      const cell = slot.cell;
      const el = document.createElement(isHeader || cell.role === 'header' ? 'th' : 'td');
      el.textContent = cellText(cell, options.headerOverrides);
      if (cell.colSpan > 1) el.colSpan = cell.colSpan;
      if (cell.rowSpan > 1) el.rowSpan = cell.rowSpan;
      if (el.tagName === 'TH' && cell.colSpan === 1) el.scope = 'col';
      tr.appendChild(el);
    });
    (isHeader ? thead : tbody).appendChild(tr);
  });

  table.appendChild(thead);
  table.appendChild(tbody);
  return table;
}

export function secureTableHtml(model: SecureTableModel, options: RenderOptions = {}): string {
  const holder = document.createElement('div');
  holder.appendChild(renderSecureTable(model, options));
  return holder.innerHTML;
}

/** 渲染馆员视图里的“原始来稿表格”：保留内部行与错位跨度，但只取文字/跨度语义 */
export function renderRawManuscriptTable(sheet: TableSheet): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'raw-table';
  const caption = document.createElement('caption');
  caption.textContent = `原稿结构 · ${sheet.name}（粉色行为内部行，原样保留供馆员核对）`;
  table.appendChild(caption);
  for (const line of sheet.lines) {
    const tr = document.createElement('tr');
    if (line.internal) tr.className = 'raw-internal-row';
    for (const seed of line.cells) {
      const el = document.createElement(line.heading ? 'th' : 'td');
      el.textContent = seed.text;
      if (seed.cols > 1) el.colSpan = seed.cols;
      if (seed.rows > 1) el.rowSpan = seed.rows;
      tr.appendChild(el);
    }
    table.appendChild(tr);
  }
  return table;
}

/** 序列化原稿 HTML 源码（含被排除的非语义属性/事件），只放入 <pre> 文本展示 */
export function buildRawHtmlSource(sheet: TableSheet): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const attrText = (attrs?: Record<string, string>) =>
    attrs ? Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('') : '';
  const rows = sheet.lines
    .map((line) => {
      const tag = line.heading ? 'th' : 'td';
      const cells = line.cells
        .map((c) => {
          const span = `${c.cols > 1 ? ` colspan="${c.cols}"` : ''}${c.rows > 1 ? ` rowspan="${c.rows}"` : ''}`;
          return `      <${tag}${span}${attrText(c.attrs)}>${esc(c.text)}</${tag}>`;
        })
        .join('\n');
      const rowAttr = line.internal ? ' audience="staff"' : '';
      return `    <tr${rowAttr}>\n${cells}\n    </tr>`;
    })
    .join('\n');
  return `<table${attrText(sheet.tableAttrs)}>\n  <caption>${esc(sheet.captionBase)}</caption>\n${rows}\n</table>`;
}

/* -------------------------------- 摘页构建 -------------------------------- */

interface ExcerptMatrixValue {
  text: string;
  colSpan: number;
  /** 同一来源格在相邻行纵向延续时合并为 rowSpan */
  spanKey: string;
}

/**
 * 按选中的连续片段构建摘页表格。选中范围之外的行/格不进入；
 * 若某片段的项目格来自选区外的跨行起点，则在摘页内把该文字“落”为普通格
 * （去跨度），保证单独阅读时每一行都读得到自己的项目。
 */
export function renderExcerptTable(
  model: SecureTableModel,
  segmentIds: string[],
  headerOverrides: Record<string, string> = {},
): HTMLTableElement {
  const selected = model.segments.filter((s) => segmentIds.includes(s.id));
  const selectedIds = new Set(selected.map((s) => s.id));
  // 保持模型中的顺序；调用方保证连续相邻
  const ordered = model.segments.filter((s) => selectedIds.has(s.id));

  const table = document.createElement('table');
  table.className = 'excerpt-table';
  const caption = document.createElement('caption');
  caption.textContent = model.caption;
  table.appendChild(caption);

  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  for (const cell of model.cells.filter((c) => c.role === 'header')) {
    const th = document.createElement('th');
    th.textContent = Object.prototype.hasOwnProperty.call(headerOverrides, cell.id)
      ? headerOverrides[cell.id] ?? cell.text
      : cell.text;
    if (cell.colSpan > 1) th.colSpan = cell.colSpan;
    if (cell.colSpan === 1) th.scope = 'col';
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  // bodyMatrix[k][c]：该摘页行在物理列上的可见值（null=空槽）
  const bodyMatrix: (ExcerptMatrixValue | null)[][] = ordered.map((seg) =>
    seg.cells.map((view) =>
      view.text === null
        ? null
        : { text: view.text, colSpan: 1, spanKey: view.cellId ?? `text-${seg.id}-${view.col}` },
    ),
  );

  const consumed = new Set<string>(); // `${k}:${c}` 已被上方 rowSpan 占用
  bodyMatrix.forEach((row, k) => {
    const tr = document.createElement('tr');
    row.forEach((value, c) => {
      const key = `${k}:${c}`;
      if (consumed.has(key)) return;
      if (value === null) {
        tr.appendChild(document.createElement('td'));
        return;
      }
      // 向下合并相同 spanKey 的连续行（仅在同一列）
      let rowSpan = 1;
      for (let k2 = k + 1; k2 < bodyMatrix.length; k2 += 1) {
        const below = bodyMatrix[k2][c];
        if (below && below.spanKey === value.spanKey) {
          rowSpan += 1;
          consumed.add(`${k2}:${c}`);
        } else break;
      }
      const td = document.createElement('td');
      td.textContent = value.text;
      if (value.colSpan > 1) td.colSpan = value.colSpan;
      if (rowSpan > 1) td.rowSpan = rowSpan;
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  return table;
}

const EXCERPT_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#f2f3ec;color:#263126;font:16px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
.excerpt-page{max-width:760px;margin:0 auto;padding:28px 22px 40px;background:#fff;min-height:100vh}
.masthead{border-bottom:3px solid #2f6b4f;padding-bottom:12px;margin-bottom:16px}
.museum{font-size:13px;color:#2f6b4f;letter-spacing:.12em}
h1{font-size:22px;margin:6px 0 4px}
.meta{font-size:13px;color:#556055;margin:0}
table{border-collapse:collapse;width:100%;margin:14px 0}
caption{caption-side:top;text-align:left;font-weight:700;font-size:16px;padding:6px 0;color:#263126}
th,td{border:1px solid #a3b2a3;padding:8px 10px;text-align:left;vertical-align:middle}
th{background:#eef4ef;font-weight:700}
tbody tr:nth-child(even) td{background:#fafcf8}
footer{margin-top:18px;padding-top:10px;border-top:1px solid #c1cbc1;font-size:12px;color:#667066;overflow-wrap:anywhere}
`.trim();

export interface ExcerptDocumentParams {
  sheet: TableSheet;
  edition: number;
  segmentLabels: string[];
  tableHtml: string;
  excerptId: string;
  signedAt: string;
}

/** 生成完全自包含的独立摘页 HTML 文档：内联样式、无脚本、无外部资源 */
export function buildExcerptDocument(params: ExcerptDocumentParams): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>公开摘页 · ${esc(params.sheet.name)}</title>
<style>${EXCERPT_CSS}</style>
</head>
<body>
<main class="excerpt-page">
  <header class="masthead">
    <div class="museum">图书馆展签安全发布台 · 馆方公开摘页</div>
    <h1>${esc(params.sheet.name)} · 活动时间与地点</h1>
    <p class="meta">材料编号 ${esc(params.sheet.id)} ｜ 修订版本 v${params.edition} ｜ 摘录片段：${esc(params.segmentLabels.join('、'))}</p>
  </header>
  ${params.tableHtml}
  <footer>本摘页由图书馆展签安全发布台签发，仅保留可公开的项目、时间与地点；馆方备注行及起点为备注行的跨格内容已全部移除。<br>签发编号 ${esc(params.excerptId)} ｜ 签发时间 ${esc(params.signedAt)}</footer>
</main>
</body>
</html>`;
}

/** 计算一次摘页选择的处理计量（单元格数、保留表头、耗时） */
export function buildExcerptDraft(
  sheet: TableSheet,
  model: SecureTableModel,
  segmentIds: string[],
  headerOverrides: Record<string, string>,
): ExcerptDraft {
  const start = performance.now();
  const tableEl = renderExcerptTable(model, segmentIds, headerOverrides);
  const tableHtml = tableEl.outerHTML;

  const selected = model.segments.filter((s) => segmentIds.includes(s.id));
  const segmentLabels = selected.map((seg) =>
    seg.cells
      .map((v) => v.text)
      .filter((t): t is string => Boolean(t))
      .join(' / '),
  );

  const headerCells = model.cells.filter((c) => c.role === 'header');
  const headers = headerCells.map((c) =>
    Object.prototype.hasOwnProperty.call(headerOverrides, c.id)
      ? headerOverrides[c.id] ?? c.text
      : c.text,
  );

  const processed = new Set<string>(headerCells.map((c) => c.id));
  for (const seg of selected) {
    for (const view of seg.cells) {
      if (view.cellId) processed.add(view.cellId);
    }
  }

  const excerptId = `draft-${segmentIds.join('-')}`;
  const documentHtml = buildExcerptDocument({
    sheet,
    edition: model.edition,
    segmentLabels,
    tableHtml,
    excerptId,
    signedAt: '',
  });

  const metrics: ExcerptMetrics = {
    segmentIds: [...segmentIds],
    headers,
    headerCellIds: headerCells.map((c) => c.id),
    processedCellIds: Array.from(processed),
    processedSourceCells: processed.size,
    visitedSourceCells: model.accessLog.length,
    buildMs: performance.now() - start,
  };

  return { tableHtml, documentHtml, fileBytes: byteLength(documentHtml), metrics };
}

/** 供自动化/自检使用：断言引擎关键边界（返回逐条结果，不抛异常） */
export function engineSelfCheck(): Array<{ name: string; pass: boolean; detail: string }> {
  const results: Array<{ name: string; pass: boolean; detail: string }> = [];
  const t1 = buildSecureModel(TABLE_SHEETS[0], 1);
  const zhanqian = t1.cells.find((c) => c.text === '展签 1');
  results.push({
    name: 'T1 公开跨行格按剩余公开行重投影为 rowSpan=2',
    pass: Boolean(zhanqian && zhanqian.rowSpan === 2 && zhanqian.row === 1 && zhanqian.col === 0),
    detail: zhanqian ? `row=${zhanqian.row} col=${zhanqian.col} rs=${zhanqian.rowSpan}` : 'missing',
  });
  const xiting = t1.cells.find((c) => c.text === '西厅');
  results.push({
    name: 'T1 西厅保持原网格地点列 col=2',
    pass: Boolean(xiting && xiting.col === 2 && xiting.row === 2),
    detail: xiting ? `row=${xiting.row} col=${xiting.col}` : 'missing',
  });
  const internalSpan = t1.accessLog.find((a) => a.text === '内部：序号 4');
  results.push({
    name: 'T1 始于内部行的跨行格被整格丢弃',
    pass: Boolean(internalSpan && internalSpan.decision === 'drop-internal-origin' && t1.cells.every((c) => !c.text.includes('内部'))),
    detail: internalSpan ? internalSpan.decision : 'missing',
  });
  results.push({
    name: 'T1 安全表无内部文字',
    pass: !JSON.stringify(t1.cells).includes('内部'),
    detail: `cells=${t1.cells.length}`,
  });
  const t6 = buildSecureModel(TABLE_SHEETS[5], 1);
  results.push({
    name: 'T6 整表内部 → 无公开行',
    pass: t6.hasPublicRows === false && t6.segments.length === 0 && t6.cells.every((c) => c.role === 'header'),
    detail: `segments=${t6.segments.length} kept=${t6.stats.keptCells} dropped=${t6.stats.droppedCells}`,
  });
  const header = t1.cells.find((c) => c.text === '时段与地点');
  results.push({
    name: 'T1 表头跨列 colSpan=2 保留',
    pass: Boolean(header && header.colSpan === 2 && header.role === 'header'),
    detail: header ? `cs=${header.colSpan}` : 'missing',
  });
  return results;
}
