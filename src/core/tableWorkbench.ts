/**
 * 安全表格工作台控制器：被 React 的 TableDesk 组件与独立 /tables/ 页面共用。
 *
 * 负责把六张样本表接入安全引擎，提供：
 * - 逐张预览（原稿馆员视图 + 安全公开表 + 公众展开同口径）；
 * - 切换新版（题注 v1/v2）、签下展签（localStorage 快照 + 附件兼容收据）；
 * - 片段选择（单段 / 连续相邻段）、改表头、签出独立摘页、重签；
 * - 实际访问单元格日志、切稿/摘页耗时与处理计量；
 * - window.__tableDesk() 与 window.fixtureState() 只读自动化出口。
 *
 * 所有公开 DOM 均由引擎用 textContent + 白名单语义属性新建，
 * 来稿属性/事件/交互不会进入任何公开输出。
 */
import { TABLE_SHEETS, TABLE_FORBIDDEN } from '../data/tableSheets';
import { byteLength } from './sanitizer';
import {
  buildExcerptDraft,
  buildSecureModel,
  engineSelfCheck,
  renderRawManuscriptTable,
  renderSecureTable,
  secureTableHtml,
  buildRawHtmlSource,
  buildExcerptDocument,
  type ExcerptDraft,
  type SecureTableModel,
} from './tableEngine';
import {
  loadTableState,
  saveTableState,
  writeLegacyReceipt,
  type ExcerptRecord,
  type TableDeskState,
  type TableSignRecord,
} from './tableStore';

export interface TableDeskApi {
  current: number;
  edition: number;
  ms: number;
  reads: number;
  kept: number;
  selection: { kind: 'single' | 'range'; segmentIds: string[] };
  timings: TableDeskState['timings'];
  headerOverrides: Record<string, string>;
  signs: TableSignRecord[];
  excerpts: ExcerptRecord[];
  lastRun: {
    kind: 'single' | 'range';
    segmentIds: string[];
    wallMs: number;
    metrics: ExcerptDraft['metrics'];
    tableHtml: string;
    documentHtml: string;
  } | null;
  model: ReturnType<typeof summarizeModel> | null;
  forbidden: string[];
  selfCheck: Array<{ name: string; pass: boolean; detail: string }>;
}

interface WorkbenchRuntime {
  persisted: TableDeskState;
  model: SecureTableModel | null;
  lastRenderMs: number;
  lastRun: (ExcerptDraft & { kind: 'single' | 'range'; wallMs: number }) | null;
  selectionIds: string[];
  selectionKind: 'single' | 'range';
  runCounter: number;
  signCounter: number;
  excerptCounter: number;
}

const MARKUP = `
<section class="tw" id="table-workbench-section">
  <div class="tw-head panel">
    <h2>安全表格 · 来稿时间地点表</h2>
    <nav class="tw-nav" aria-label="表格操作">
      <label class="tw-field">查看
        <select id="which" aria-label="材料号"></select>
      </label>
      <button id="change" type="button">切换新版</button>
      <button id="save" type="button" class="tw-primary">签下公开表格</button>
    </nav>
    <p id="status" class="tw-status" role="status"></p>
  </div>

  <div class="tw-grid">
    <article class="panel tw-panel">
      <h3>原稿表格（馆员视图：内部行粉色高亮，属性原样留档）</h3>
      <div id="table-staff-raw" class="tw-raw"></div>
      <details class="tw-source-details">
        <summary>查看原稿 HTML 源码（含被排除的非语义属性/事件）</summary>
        <pre id="table-source"></pre>
      </details>
    </article>

    <article class="panel tw-panel">
      <h3>安全表格预览（公开口径：内部行与文字已移除）</h3>
      <div id="result" class="tw-result"></div>
      <output id="receipt" class="tw-receipt" aria-live="polite"></output>
    </article>
  </div>

  <article class="panel tw-panel">
    <h3>公众展开 <span class="tw-badge">与预览同一引擎、同一口径</span></h3>
    <div id="table-public-view" class="tw-public"></div>
    <h4 class="tw-subhead">已签下的展签（保存于本机，重开仍在）</h4>
    <div id="table-signed-view" class="tw-signed-view"></div>
    <div id="table-sign-list" class="tw-sign-list"></div>
  </article>

  <article class="panel tw-panel tw-excerpt-panel">
    <h3>独立公开摘页（可签出供场外单独打开）</h3>
    <p class="tw-hint">用本张表中<b>跨越内部行的活动组</b>：点“选此段”取一段；或在下方选择起止片段连续选取相邻几段；可改表头后对其中一份重签。摘页只含公开项目、时间与地点。</p>
    <div id="segment-list" class="tw-segments"></div>
    <div class="tw-range-row">
      <label class="tw-field">连续相邻片段
        <select id="range-start" aria-label="起始片段"></select>
        <span>至</span>
        <select id="range-end" aria-label="结束片段"></select>
      </label>
      <button id="range-apply" type="button">应用连续选择</button>
    </div>
    <div id="header-editor" class="tw-header-editor"></div>
    <div class="tw-excerpt-actions">
      <button id="excerpt-sign" type="button" class="tw-primary">签出独立摘页</button>
      <button id="excerpt-open" type="button">单独打开最新摘页</button>
      <button id="excerpt-download" type="button">下载摘页 .html</button>
      <span id="excerpt-status" class="tw-status" data-excerpt-state="idle" role="status"></span>
    </div>
    <h4 class="tw-subhead">摘页预览（选定后应在 600ms 内出现正确表格）</h4>
    <div id="excerpt-preview" class="tw-excerpt-preview"></div>
    <div id="excerpt-list" class="tw-excerpt-list"></div>
  </article>

  <section class="panel tw-panel" id="table-metrics">
    <h3>处理计量与实际访问单元格</h3>
    <ul class="tw-metrics-list">
      <li>冷开首张表渲染：<b data-tw-metric="initial">—</b>（验收限 600 ms，860×680 Chromium 四倍 CPU 降速）</li>
      <li>最近逐张切表等待：<b data-tw-metric="switch">—</b>（限 600 ms）</li>
      <li>最近切换新版等待：<b data-tw-metric="change">—</b></li>
      <li>最近摘页生成等待：<b data-tw-metric="excerpt">—</b>（限 600 ms）</li>
      <li>当前表实际访问源单元格：<b data-tw-metric="reads">0</b>；保留：<b data-tw-metric="kept">0</b>；移除内部来源：<b data-tw-metric="dropped">0</b></li>
    </ul>
    <div class="tw-celllog-wrap">
      <table id="cell-log" class="tw-celllog">
        <thead><tr><th>原稿行</th><th>格序</th><th>原文</th><th>cols×rows</th><th>原网格位</th><th>判定</th><th>投影跨度</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </section>
</section>`;

function fmtMs(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : `${v.toFixed(2)} ms`;
}

function summarizeModel(model: SecureTableModel) {
  return {
    sheetId: model.sheetId,
    sheetName: model.sheetName,
    edition: model.edition,
    caption: model.caption,
    columnCount: model.columnCount,
    hasPublicRows: model.hasPublicRows,
    stats: model.stats,
    segments: model.segments.map((s) => ({
      id: s.id,
      bodyIndex: s.bodyIndex,
      originLine: s.originLine,
      cells: s.cells,
    })),
    cells: model.cells.map((c) => ({
      id: c.id,
      role: c.role,
      text: c.text,
      row: c.row,
      col: c.col,
      rowSpan: c.rowSpan,
      colSpan: c.colSpan,
      originLine: c.originLine,
      originCell: c.originCell,
    })),
    accessLog: model.accessLog,
    removedInternalTexts: model.removedInternalTexts,
  };
}

function headerCoveringColumn(model: SecureTableModel, col: number): string {
  const h = model.cells.find((c) => c.role === 'header' && c.col <= col && col < c.col + c.colSpan);
  return h?.text ?? '表头';
}

export function mountTableWorkbench(root: HTMLElement): { destroy: () => void } {
  root.innerHTML = MARKUP;

  const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`table workbench missing element #${id}`);
    return el as T;
  };

  const which = $<HTMLSelectElement>('which');
  const changeBtn = $<HTMLButtonElement>('change');
  const saveBtn = $<HTMLButtonElement>('save');
  const statusEl = $('status');
  const staffRaw = $('table-staff-raw');
  const sourcePre = $<HTMLPreElement>('table-source');
  const result = $('result');
  const receipt = $<HTMLOutputElement>('receipt');
  const publicView = $('table-public-view');
  const signedView = $('table-signed-view');
  const signList = $('table-sign-list');
  const segmentList = $('segment-list');
  const rangeStart = $<HTMLSelectElement>('range-start');
  const rangeEnd = $<HTMLSelectElement>('range-end');
  const rangeApply = $<HTMLButtonElement>('range-apply');
  const headerEditor = $('header-editor');
  const excerptSign = $<HTMLButtonElement>('excerpt-sign');
  const excerptOpen = $<HTMLButtonElement>('excerpt-open');
  const excerptDownload = $<HTMLButtonElement>('excerpt-download');
  const excerptStatus = $<HTMLSpanElement>('excerpt-status');
  const excerptPreview = $('excerpt-preview');
  const excerptList = $('excerpt-list');
  const cellLogBody = $<HTMLTableElement>('cell-log').querySelector('tbody')!;
  const metricInitial = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="initial"]')!;
  const metricSwitch = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="switch"]')!;
  const metricChange = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="change"]')!;
  const metricExcerpt = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="excerpt"]')!;
  const metricReads = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="reads"]')!;
  const metricKept = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="kept"]')!;
  const metricDropped = $<HTMLElement>('table-metrics').querySelector('[data-tw-metric="dropped"]')!;

  const rt: WorkbenchRuntime = {
    persisted: loadTableState(),
    model: null,
    lastRenderMs: 0,
    lastRun: null,
    selectionIds: [],
    selectionKind: 'single',
    runCounter: 0,
    signCounter: 0,
    excerptCounter: 0,
  };

  for (let i = 0; i < TABLE_SHEETS.length; i += 1) {
    which.append(new Option(TABLE_SHEETS[i].name, String(i)));
  }

  function persist(): void {
    saveTableState(rt.persisted);
  }

  function setExcerptStatus(text: string, state: 'ready' | 'idle' | 'signed' = 'ready'): void {
    excerptStatus.textContent = text;
    excerptStatus.dataset.excerptState = state;
  }

  function renderMetrics(): void {
    const t = rt.persisted.timings;
    metricInitial.textContent = fmtMs(t.initialMs);
    metricSwitch.textContent = fmtMs(t.lastSwitchMs);
    metricChange.textContent = fmtMs(t.lastChangeMs);
    metricExcerpt.textContent = fmtMs(t.lastExcerptMs);
    metricReads.textContent = String(rt.model?.accessLog.length ?? 0);
    metricKept.textContent = String(rt.model?.stats.keptCells ?? 0);
    metricDropped.textContent = String(rt.model?.stats.droppedCells ?? 0);
  }

  function renderCellLog(): void {
    cellLogBody.replaceChildren();
    if (!rt.model) return;
    for (const a of rt.model.accessLog) {
      const tr = document.createElement('tr');
      const vals = [
        String(a.lineIndex + 1),
        String(a.cellIndex + 1),
        a.text,
        `${a.cols}×${a.rows}`,
        `r${a.gridRow + 1}c${a.gridCol + 1}`,
        a.decision === 'keep-header' ? '保留·表头' : a.decision === 'keep-data' ? '保留·公开格' : '移除·内部起点',
        a.projectedRowSpan === null ? '—' : `${a.projectedColSpan}×${a.projectedRowSpan}`,
      ];
      for (const v of vals) {
        const td = document.createElement('td');
        td.textContent = v;
        if (v.startsWith('移除')) td.className = 'tw-log-drop';
        tr.appendChild(td);
      }
      cellLogBody.appendChild(tr);
    }
  }

  function renderSegmentControls(): void {
    segmentList.replaceChildren();
    rangeStart.replaceChildren();
    rangeEnd.replaceChildren();
    const model = rt.model;
    if (!model || model.segments.length === 0) {
      const p = document.createElement('p');
      p.className = 'tw-hint';
      p.textContent = '本张表没有公开行，无可选片段，也不能签出摘页。';
      segmentList.appendChild(p);
      return;
    }

    model.segments.forEach((seg, idx) => {
      const card = document.createElement('div');
      card.className = 'seg-card';
      card.dataset.segCard = seg.id;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'seg-single';
      btn.dataset.segSingle = seg.id;
      btn.textContent = `选此段（片段 ${idx + 1}）`;
      card.appendChild(btn);

      const grid = document.createElement('div');
      grid.className = 'seg-grid';
      seg.cells.forEach((view) => {
        const cell = document.createElement('span');
        cell.className = 'seg-cell';
        cell.dataset.col = String(view.col);
        const label = document.createElement('span');
        label.className = 'seg-col-label';
        label.textContent = headerCoveringColumn(model, view.col);
        const value = document.createElement('span');
        value.className = 'seg-col-value';
        value.textContent = view.text ?? '（原稿无公开时间，槽位随内部格移除留空）';
        if (view.text === null) value.className += ' seg-empty';
        if (view.spanned) value.className += ' seg-spanned';
        cell.append(label, value);
        grid.appendChild(cell);
      });
      card.appendChild(grid);
      segmentList.appendChild(card);

      const optLabel = `片段 ${idx + 1}：${seg.cells.map((v) => v.text ?? '空').join(' / ')}`;
      rangeStart.append(new Option(optLabel, seg.id));
      rangeEnd.append(new Option(optLabel, seg.id));
    });

    // 默认连续选择 = 跨越内部行的活动组两段（10:00/东厅 + 西厅）
    const ids = model.segments.map((s) => s.id);
    rangeStart.value = ids[0];
    rangeEnd.value = ids[Math.min(1, ids.length - 1)];
  }

  function renderHeaderEditor(): void {
    headerEditor.replaceChildren();
    const model = rt.model;
    if (!model) return;
    const headers = model.cells.filter((c) => c.role === 'header');
    if (headers.length === 0) {
      headerEditor.textContent = '（本表无表头）';
      return;
    }
    const title = document.createElement('span');
    title.className = 'tw-header-title';
    title.textContent = '改表头（仅作用于摘页/重签口径）：';
    headerEditor.appendChild(title);
    for (const h of headers) {
      const label = document.createElement('label');
      label.className = 'tw-header-field';
      label.textContent = `列 ${h.col + 1}${h.colSpan > 1 ? `（跨 ${h.colSpan} 列）` : ''}`;
      const input = document.createElement('input');
      input.type = 'text';
      input.id = `header-input-${h.id}`;
      input.value = rt.persisted.headerOverrides[h.id] ?? h.text;
      input.dataset.headerCellId = h.id;
      input.addEventListener('input', () => {
        rt.persisted.headerOverrides[h.id] = input.value;
        persist();
        rebuildExcerptPreview();
      });
      label.appendChild(input);
      headerEditor.appendChild(label);
    }
  }

  function renderSignList(): void {
    signList.replaceChildren();
    const signs = rt.persisted.signs;
    if (signs.length === 0) {
      const p = document.createElement('p');
      p.className = 'tw-hint';
      p.textContent = '尚未签下任何表格展签。';
      signList.appendChild(p);
      return;
    }
    for (const sign of [...signs].reverse()) {
      const card = document.createElement('div');
      card.className = 'sign-card';
      const info = document.createElement('span');
      info.className = 'sign-info';
      info.textContent = `✓ ${sign.sheetName}（${sign.sheetId}）新版 v${sign.edition} ｜ ${sign.caption} ｜ 保留 ${sign.keptCells} 格 ｜ ${new Date(sign.signedAt).toLocaleString()}`;
      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.dataset.signView = sign.id;
      viewBtn.textContent = '展开签本';
      card.append(info, viewBtn);
      signList.appendChild(card);
    }
  }

  function renderSignedView(latest?: TableSignRecord): void {
    const sign = latest ?? rt.persisted.signs.at(-1) ?? null;
    signedView.replaceChildren();
    if (!sign) {
      signedView.textContent = '签下的公开表格会在此按保存快照展开。';
      return;
    }
    const holder = document.createElement('div');
    holder.innerHTML = sign.secureHtml; // 内容由引擎生成，仅含白名单表格语义
    signedView.appendChild(holder.firstElementChild ?? holder);
    const note = document.createElement('p');
    note.className = 'tw-status';
    note.textContent = `签本快照：${sign.id}（${sign.sheetName} v${sign.edition}），重开后从本机存储恢复。`;
    signedView.appendChild(note);
  }

  function renderExcerptList(): void {
    excerptList.replaceChildren();
    const excerpts = rt.persisted.excerpts;
    if (excerpts.length === 0) {
      const p = document.createElement('p');
      p.className = 'tw-hint';
      p.textContent = '还没有签出摘页。选择片段后点“签出独立摘页”。';
      excerptList.appendChild(p);
      return;
    }
    for (const ex of [...excerpts].reverse()) {
      const card = document.createElement('div');
      card.className = 'excerpt-card';
      const info = document.createElement('div');
      info.className = 'excerpt-info';
      const head = document.createElement('b');
      head.textContent = `${ex.kind === 'single' ? '单段摘页' : '连续相邻摘页'} · ${ex.sheetName} v${ex.edition} · ${ex.id}${ex.resignedFrom ? `（重签自 ${ex.resignedFrom}）` : ''}`;
      const meta = document.createElement('span');
      meta.textContent = `片段 ${ex.segmentIds.join(',')} ｜ 表头：${ex.headers.join(' / ')} ｜ 处理原表单元格 ${ex.metrics.processedSourceCells}（整表访问 ${ex.metrics.visitedSourceCells}）｜ 完整文件 ${ex.fileBytes} 字节`;
      info.append(head, document.createElement('br'), meta);

      const actions = document.createElement('div');
      actions.className = 'excerpt-actions';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.dataset.excerptOpen = ex.id;
      openBtn.textContent = '单独打开';
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.dataset.excerptDownload = ex.id;
      dlBtn.textContent = '下载 .html';
      const reBtn = document.createElement('button');
      reBtn.type = 'button';
      reBtn.dataset.excerptResign = ex.id;
      reBtn.textContent = '用当前表头重签';
      actions.append(openBtn, dlBtn, reBtn);
      card.append(info, actions);
      excerptList.appendChild(card);
    }
  }

  function rebuildExcerptPreview(): ExcerptDraft | null {
    const model = rt.model;
    if (!model || model.segments.length === 0 || rt.selectionIds.length === 0) {
      excerptPreview.replaceChildren();
      excerptStatus.dataset.excerptState = 'idle';
      return null;
    }
    const t0 = performance.now();
    const draft = buildExcerptDraft(TABLE_SHEETS[rt.persisted.current], model, rt.selectionIds, rt.persisted.headerOverrides);
    const wallMs = performance.now() - t0;
    rt.lastRun = { ...draft, kind: rt.selectionKind, wallMs };
    excerptPreview.innerHTML = draft.tableHtml;
    const table = excerptPreview.querySelector('table');
    if (table) table.setAttribute('data-excerpt-ready', 'true');
    excerptStatus.dataset.excerptState = 'ready';
    setExcerptStatus(
      `正确摘页已预览：${rt.selectionIds.length} 段 ｜ 处理原表单元格 ${draft.metrics.processedSourceCells} 个 ｜ 保留表头 ${draft.metrics.headers.length} 项：${draft.metrics.headers.join(' / ')} ｜ 完整摘页文件约 ${draft.fileBytes} 字节 ｜ 引擎 ${draft.metrics.buildMs.toFixed(2)} ms / 挂钟 ${wallMs.toFixed(2)} ms`,
      'ready',
    );
    rt.persisted.timings.lastExcerptMs = draft.metrics.buildMs;
    persist();
    renderMetrics();
    return draft;
  }

  function renderSheet(reason: 'initial' | 'switch' | 'change'): void {
    const t0 = performance.now();
    const index = rt.persisted.current;
    const edition = rt.persisted.edition;
    const sheet = TABLE_SHEETS[index];
    const model = buildSecureModel(sheet, edition);
    rt.model = model;
    rt.lastRenderMs = performance.now() - t0;

    which.value = String(index);
    statusEl.textContent = `当前材料：${sheet.name}（${sheet.id}）｜ 当前修订：新版 v${edition}${edition === 2 ? '（题注已切到新版）' : ''}｜ 本张访问源单元格 ${model.accessLog.length} 个`;

    staffRaw.replaceChildren(renderRawManuscriptTable(sheet));
    sourcePre.textContent = buildRawHtmlSource(sheet);

    result.replaceChildren();
    if (model.hasPublicRows) {
      result.appendChild(renderSecureTable(model));
    } else {
      const empty = document.createElement('p');
      empty.className = 'no-public-rows';
      empty.dataset.noPublic = 'true';
      empty.textContent = '没有公开行';
      result.appendChild(empty);
    }

    // 公众展开：同一模型、同一渲染函数 → 同一口径
    publicView.replaceChildren();
    if (model.hasPublicRows) {
      publicView.appendChild(renderSecureTable(model));
    } else {
      const empty = document.createElement('p');
      empty.className = 'no-public-rows';
      empty.textContent = '没有公开行（该表正文均为馆内安排，公众侧不呈现表格）';
      publicView.appendChild(empty);
    }

    renderCellLog();
    renderSegmentControls();
    renderHeaderEditor();
    renderMetrics();

    if (reason === 'initial') rt.persisted.timings.initialMs = rt.lastRenderMs;
    if (reason === 'switch') rt.persisted.timings.lastSwitchMs = rt.lastRenderMs;
    if (reason === 'change') rt.persisted.timings.lastChangeMs = rt.lastRenderMs;
    persist();

    // 切表后默认选中第一段并重建摘页预览
    rt.selectionKind = 'single';
    rt.selectionIds = model.segments.length > 0 ? [model.segments[0].id] : [];
    rebuildExcerptPreview();
  }

  /* -------------------------------- 事件 -------------------------------- */

  which.addEventListener('change', () => {
    const next = Number(which.value);
    if (next === rt.persisted.current) return;
    rt.persisted.current = next;
    renderSheet('switch');
  });

  changeBtn.addEventListener('click', () => {
    rt.persisted.edition = rt.persisted.edition === 1 ? 2 : 1;
    renderSheet('change');
  });

  saveBtn.addEventListener('click', () => {
    const model = rt.model;
    if (!model || !model.hasPublicRows) {
      receipt.textContent = JSON.stringify({ ok: false, reason: '该表没有公开行，不能签下公开表格' });
      return;
    }
    rt.signCounter += 1;
    const id = `sign-T${rt.persisted.current + 1}-v${rt.persisted.edition}-${Date.now().toString(36)}-${rt.signCounter}`;
    const secureHtml = secureTableHtml(model);
    const record: TableSignRecord = {
      id,
      sheetIndex: rt.persisted.current,
      sheetId: model.sheetId,
      sheetName: model.sheetName,
      edition: rt.persisted.edition,
      caption: model.caption,
      secureHtml,
      sourceCells: model.stats.sourceCells,
      keptCells: model.stats.keptCells,
      signedAt: new Date().toISOString(),
    };
    rt.persisted.signs.push(record);
    writeLegacyReceipt(rt.persisted.current, rt.persisted.edition, secureHtml);
    persist();
    renderSignList();
    renderSignedView(record);
    receipt.textContent = JSON.stringify({ current: rt.persisted.current, edition: rt.persisted.edition, table: secureHtml, signId: id });
    setExcerptStatus(`已签下 ${record.sheetName} v${record.edition} 展签（${id}），并写入本机存储。`, 'signed');
  });

  segmentList.addEventListener('click', (ev) => {
    const btn = (ev.target as Element).closest?.('[data-seg-single]') as HTMLButtonElement | null;
    if (!btn) return;
    const id = btn.dataset.segSingle!;
    rt.selectionKind = 'single';
    rt.selectionIds = [id];
    rebuildExcerptPreview();
  });

  rangeApply.addEventListener('click', () => {
    const model = rt.model;
    if (!model || model.segments.length === 0) return;
    const startId = rangeStart.value;
    const endId = rangeEnd.value;
    const startIdx = model.segments.findIndex((s) => s.id === startId);
    const endIdx = model.segments.findIndex((s) => s.id === endId);
    if (startIdx < 0 || endIdx < 0) return;
    const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
    rt.selectionKind = 'range';
    rt.selectionIds = model.segments.slice(lo, hi + 1).map((s) => s.id);
    rebuildExcerptPreview();
  });

  function currentDraftForSign(): ExcerptDraft | null {
    if (!rt.lastRun) rebuildExcerptPreview();
    return rt.lastRun;
  }

  excerptSign.addEventListener('click', () => {
    const draft = currentDraftForSign();
    const model = rt.model;
    if (!draft || !model) return;
    rt.excerptCounter += 1;
    const id = `ex-${Date.now().toString(36)}-${rt.excerptCounter}`;
    const sheet = TABLE_SHEETS[rt.persisted.current];
    const selected = model.segments.filter((s) => rt.selectionIds.includes(s.id));
    const segmentLabels = selected
      .map((seg) => seg.cells.map((v) => v.text).filter((t): t is string => Boolean(t)).join(' / '));
    const documentHtml = buildExcerptDocument({
      sheet,
      edition: rt.persisted.edition,
      segmentLabels,
      tableHtml: draft.tableHtml,
      excerptId: id,
      signedAt: new Date().toISOString(),
    });
    const record: ExcerptRecord = {
      id,
      sheetIndex: rt.persisted.current,
      sheetId: sheet.id,
      sheetName: sheet.name,
      edition: rt.persisted.edition,
      kind: rt.selectionKind,
      segmentIds: [...rt.selectionIds],
      segmentLabels,
      headerOverrides: { ...rt.persisted.headerOverrides },
      headers: draft.metrics.headers,
      html: documentHtml,
      fileBytes: byteLength(documentHtml),
      metrics: draft.metrics,
      createdAt: new Date().toISOString(),
    };
    rt.persisted.excerpts.push(record);
    persist();
    renderExcerptList();
    setExcerptStatus(`已签出独立摘页 ${id}：${record.fileBytes} 字节，可“单独打开”或“下载 .html”。`, 'signed');
  });

  function excerptPageUrl(id: string): string {
    // 主站在根路径，独立 /tables/ 页在子目录：摘页入口始终位于站点根
    const path = window.location.pathname;
    const dir = path.endsWith('/') ? path : path.slice(0, path.lastIndexOf('/') + 1);
    const rootDir = dir.replace(/\/tables\/?$/, '/');
    return `${rootDir}excerpt.html?id=${encodeURIComponent(id)}`;
  }

  function openExcerptPage(id: string): void {
    window.open(excerptPageUrl(id), '_blank', 'noopener');
  }

  excerptOpen.addEventListener('click', () => {
    const latest = rt.persisted.excerpts.at(-1);
    if (latest) openExcerptPage(latest.id);
    else setExcerptStatus('还没有签出摘页。', 'idle');
  });

  excerptDownload.addEventListener('click', () => {
    const latest = rt.persisted.excerpts.at(-1);
    if (!latest) {
      setExcerptStatus('还没有签出摘页。', 'idle');
      return;
    }
    const blob = new Blob([latest.html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `公开摘页-${latest.sheetName}-${latest.kind}-${latest.id}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  signList.addEventListener('click', (ev) => {
    const btn = (ev.target as Element).closest?.('[data-sign-view]') as HTMLButtonElement | null;
    if (!btn) return;
    const sign = rt.persisted.signs.find((s) => s.id === btn.dataset.signView);
    if (sign) renderSignedView(sign);
  });

  excerptList.addEventListener('click', (ev) => {
    const target = ev.target as Element;
    const openBtn = target.closest?.('[data-excerpt-open]') as HTMLButtonElement | null;
    const dlBtn = target.closest?.('[data-excerpt-download]') as HTMLButtonElement | null;
    const reBtn = target.closest?.('[data-excerpt-resign]') as HTMLButtonElement | null;
    if (openBtn) {
      openExcerptPage(openBtn.dataset.excerptOpen!);
      return;
    }
    if (dlBtn) {
      const ex = rt.persisted.excerpts.find((e) => e.id === dlBtn.dataset.excerptDownload);
      if (ex) {
        const blob = new Blob([ex.html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `公开摘页-${ex.id}.html`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
      return;
    }
    if (reBtn) {
      const origin = rt.persisted.excerpts.find((e) => e.id === reBtn.dataset.excerptResign);
      const model = rt.model;
      if (!origin || !model) return;
      // 回到原摘页的片段选择，但使用当前表头覆盖重新构建并签发一份新记录
      rt.selectionKind = origin.kind;
      rt.selectionIds = [...origin.segmentIds];
      const draft = buildExcerptDraft(TABLE_SHEETS[rt.persisted.current], model, rt.selectionIds, rt.persisted.headerOverrides);
      rt.lastRun = { ...draft, kind: origin.kind, wallMs: 0 };
      excerptPreview.innerHTML = draft.tableHtml;
      excerptPreview.querySelector('table')?.setAttribute('data-excerpt-ready', 'true');
      rt.excerptCounter += 1;
      const id = `ex-${Date.now().toString(36)}-${rt.excerptCounter}`;
      const sheet = TABLE_SHEETS[rt.persisted.current];
      const selected = model.segments.filter((s) => rt.selectionIds.includes(s.id));
      const segmentLabels = selected
        .map((seg) => seg.cells.map((v) => v.text).filter((t): t is string => Boolean(t)).join(' / '));
      const documentHtml = buildExcerptDocument({
        sheet,
        edition: rt.persisted.edition,
        segmentLabels,
        tableHtml: draft.tableHtml,
        excerptId: id,
        signedAt: new Date().toISOString(),
      });
      const record: ExcerptRecord = {
        id,
        sheetIndex: origin.sheetIndex,
        sheetId: origin.sheetId,
        sheetName: origin.sheetName,
        edition: rt.persisted.edition,
        kind: origin.kind,
        segmentIds: [...origin.segmentIds],
        segmentLabels,
        headerOverrides: { ...rt.persisted.headerOverrides },
        headers: draft.metrics.headers,
        html: documentHtml,
        fileBytes: byteLength(documentHtml),
        metrics: draft.metrics,
        createdAt: new Date().toISOString(),
        resignedFrom: origin.id,
      };
      rt.persisted.excerpts.push(record);
      persist();
      renderExcerptList();
      setExcerptStatus(`已按当前表头重签 ${origin.id} → 新摘页 ${id}（${record.fileBytes} 字节）。`, 'signed');
    }
  });

  /* ------------------------------ 自动化出口 ------------------------------ */

  const tableDeskApi = (): TableDeskApi => ({
    current: rt.persisted.current,
    edition: rt.persisted.edition,
    ms: rt.lastRenderMs,
    reads: rt.model?.accessLog.length ?? 0,
    kept: rt.model?.stats.keptCells ?? 0,
    selection: { kind: rt.selectionKind, segmentIds: [...rt.selectionIds] },
    timings: rt.persisted.timings,
    headerOverrides: { ...rt.persisted.headerOverrides },
    signs: rt.persisted.signs,
    excerpts: rt.persisted.excerpts,
    lastRun: rt.lastRun
      ? {
          kind: rt.lastRun.kind,
          segmentIds: [...rt.selectionIds],
          wallMs: rt.lastRun.wallMs,
          metrics: rt.lastRun.metrics,
          tableHtml: rt.lastRun.tableHtml,
          documentHtml: rt.lastRun.documentHtml,
        }
      : null,
    model: rt.model ? summarizeModel(rt.model) : null,
    forbidden: TABLE_FORBIDDEN,
    selfCheck: engineSelfCheck(),
  });

  (window as unknown as { __tableDesk: () => TableDeskApi }).__tableDesk = tableDeskApi;
  // 与复现附件 tables/app.js 的 window.fixtureState 同名兼容，并扩展完整计量
  (window as unknown as { fixtureState: () => Record<string, unknown> }).fixtureState = () => {
    const api = tableDeskApi();
    return {
      current: api.current,
      edition: api.edition,
      ms: api.ms,
      reads: api.reads,
      kept: api.kept,
      selection: api.selection,
      timings: api.timings,
      signs: api.signs.length,
      excerpts: api.excerpts.length,
      lastRun: api.lastRun ? { metrics: api.lastRun.metrics, wallMs: api.lastRun.wallMs } : null,
      model: api.model,
      selfCheck: api.selfCheck,
    };
  };

  // 首次渲染（冷开第一张表）
  renderSheet('initial');
  renderSignList();
  renderExcerptList();
  const latestSign = rt.persisted.signs.at(-1);
  if (latestSign) renderSignedView(latestSign);

  return {
    destroy() {
      delete (window as unknown as { __tableDesk?: unknown }).__tableDesk;
      delete (window as unknown as { fixtureState?: unknown }).fixtureState;
      root.innerHTML = '';
    },
  };
}
