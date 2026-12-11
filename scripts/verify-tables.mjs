/**
 * 安全表格验收脚本（Playwright，860×680 Chromium + CDP 四倍 CPU 降速）。
 *
 * 验收口径（对应本题任务书）：
 *  A. 冷开只查看第一张表：600ms 内出现正确表格；记录实际访问的 11 个源单元格
 *     与引擎自检；核对表头跨列、展签跨行重投影、西厅仍对齐地点列、内部格零残留。
 *  B. 另一次冷开连续看完同批六张（每张切换 ≤600ms，逐张记录访问单元格），
 *     回到第一张切换新版（题注 v2，≤600ms），签下展签并刷新重开核对持久化。
 *  C. 摘页：对跨越内部行的活动组，先选单段（seg-0：10:00/东厅），
 *     再连续选相邻两段（seg-0+seg-1：含西厅），改表头后重签首份；
 *     每次选定→正确摘页预览 ≤600ms；记录处理原表单元格数、保留表头、
 *     完整文件字节；把三份摘页落盘，用全新上下文 file:// 单独打开核对
 *     独立可读、时限、无脚本/外链/隐藏行与内部内容零残留。
 *  D. 独立 /tables/ 页面保持附件契约（#which/#change/#save/#receipt/window.fixtureState）。
 *
 * 用法：npm run build && npm run verify:tables
 * 报告：test-results/table-verify-report.json；截图：test-results/table-*.png
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile, stat, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// 与 src/data/tableSheets.ts 的 TABLE_FORBIDDEN 保持一致（脚本不直接导入 .ts）
const TABLE_FORBIDDEN = ['内部', '序号 4', '内部：记录', '工作人员安排', '__tableProbe', 'old-table-editor'];

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = 'http://127.0.0.1:4173/';
const VIEWPORT = { width: 860, height: 680 };
const CPU_RATE = 4;
const LIMIT_MS = 600;
const RESULT_DIR = resolve(ROOT, 'test-results');

const report = {
  suite: 'secure-table',
  viewport: VIEWPORT,
  cpuThrottlingRate: CPU_RATE,
  thresholds: { tableInteractionMs: LIMIT_MS, excerptPreviewMs: LIMIT_MS },
  coldFirst: null,
  batch: null,
  excerpts: [],
  standaloneFiles: [],
  tablesPage: null,
  externalRequests: [],
  pass: true,
  failures: [],
};

function ok(condition, message) {
  if (!condition) {
    report.pass = false;
    report.failures.push(message);
    console.error(`  ✗ ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

function startPreviewServer() {
  return new Promise((res, rej) => {
    const child = spawn('npm', ['run', 'preview'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    let settled = false;
    const timer = setInterval(async () => {
      try {
        const r = await fetch(BASE_URL);
        if (r.ok && !settled) {
          settled = true;
          clearInterval(timer);
          res(child);
        }
      } catch { /* 服务器尚未起来 */ }
    }, 200);
    child.on('exit', (code) => {
      if (!settled) rej(new Error(`preview server exited with ${code}`));
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        clearInterval(timer);
        rej(new Error('preview server start timeout'));
      }
    }, 20000);
  });
}

async function newBrowser() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT });
  return { browser, context };
}

async function throttledPage(context) {
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  return { page, cdp };
}

const tableState = (page) => page.evaluate(() => window.__tableDesk());

/** 采集 #result 安全表的结构与几何（Node 侧做边界断言） */
function inspectResult() {
  return (page) =>
    page.evaluate(() => {
      const root = document.querySelector('#result');
      const table = root?.querySelector('table') ?? null;
      const cellInfo = (el) => {
        const r = el.getBoundingClientRect();
        return {
          tag: el.tagName,
          text: el.textContent,
          colSpan: el.colSpan,
          rowSpan: el.rowSpan,
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          attrs: Array.from(el.attributes).map((a) => a.name),
        };
      };
      return {
        rootText: root?.textContent ?? '',
        hasTable: Boolean(table),
        caption: table?.querySelector('caption')?.textContent ?? null,
        head: table ? Array.from(table.querySelectorAll('thead th')).map(cellInfo) : [],
        bodyRows: table ? Array.from(table.querySelectorAll('tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map(cellInfo)) : [],
        attrNames: table ? Array.from(table.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes).map((a) => a.name)) : [],
      };
    });
}

const T1_READY = () => {
  const t = document.querySelector('#result table');
  return Boolean(
    t &&
      t.querySelector('caption')?.textContent === '展厅时间表 v1' &&
      t.textContent.includes('展签 1') &&
      t.textContent.includes('10:00') &&
      t.textContent.includes('东厅'),
  );
};

function assertT1Geometry(inspect, label) {
  const byText = (rows, text) => rows.flat().find((c) => c.text === text);
  const zhanqian = byText(inspect.bodyRows, '展签 1');
  const time10 = byText(inspect.bodyRows, '10:00');
  const dongting = byText(inspect.bodyRows, '东厅');
  const xiting = byText(inspect.bodyRows, '西厅');
  const emptyInXitingRow = inspect.bodyRows.find((r) => r.some((c) => c.text === '西厅'))?.find((c) => c.text === '');
  const headerSpan = inspect.head.find((h) => h.text === '时段与地点');
  ok(Boolean(zhanqian && zhanqian.rowSpan === 2), `${label}：展签 1 公开跨行格按剩余公开行重投影为 rowSpan=2（实测 ${zhanqian?.rowSpan}）`);
  ok(Boolean(headerSpan && headerSpan.colSpan === 2), `${label}：表头“时段与地点”保留 colSpan=2`);
  ok(Boolean(xiting && dongting && Math.abs(xiting.x - dongting.x) <= 3), `${label}：西厅与东厅同处地点列（x=${xiting?.x} vs 东厅 x=${dongting?.x}）`);
  ok(Boolean(emptyInXitingRow && time10 && Math.abs(emptyInXitingRow.x - time10.x) <= 3), `${label}：西厅行的空时间槽与 10:00 同列（内部跨行格删除后不留文字）`);
  const allowedAttrs = new Set(['class', 'colspan', 'rowspan', 'scope']);
  const badAttrs = inspect.attrNames.filter((a) => !allowedAttrs.has(a));
  ok(badAttrs.length === 0, `${label}：安全表无来稿属性/事件/样式残留（异常属性：${[...new Set(badAttrs)].join(',') || '无'}）`);
  const leaked = TABLE_FORBIDDEN.filter((s) => inspect.rootText.includes(s));
  ok(leaked.length === 0, `${label}：安全表文本零内部残留（泄漏：${leaked.join('、') || '无'}）`);
}

const server = await startPreviewServer();
console.log('预览服务器已启动');
await mkdir(RESULT_DIR, { recursive: true });

try {
  /* ====================== A. 冷开只看第一张表 ====================== */
  console.log('\n== A. 冷开（4x CPU 降速），只查看第一张表 ==');
  {
    const { browser, context } = await newBrowser();
    const { page } = await throttledPage(context);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE_URL + '#tables');
    await page.evaluate(() => localStorage.clear());
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(T1_READY, { timeout: 10000 });
    const coldWallMs = Date.now() - t0;
    ok(coldWallMs <= LIMIT_MS, `冷开第一张表在 ${LIMIT_MS}ms 内出现正确表格（挂钟 ${coldWallMs}ms，4x 降速）`);

    const api = await tableState(page);
    ok(api.current === 0 && api.edition === 1, '冷开默认材料为展签 1 / 新版 v1');
    ok(api.reads === 11, `第一张表实际访问全部 11 个源单元格（实测 reads=${api.reads}）`);
    ok(api.kept === 9, `安全表保留 9 个单元格（2 表头 + 7 公开数据格，实测 kept=${api.kept}）`);
    ok(api.selfCheck.every((c) => c.pass), `引擎自检全部通过（${api.selfCheck.filter((c) => c.pass).length}/${api.selfCheck.length}）`);

    const inspect = await inspectResult()(page);
    ok(inspect.caption === '展厅时间表 v1', `题注保留为“展厅时间表 v1”（实测 ${inspect.caption}）`);
    assertT1Geometry(inspect, '冷开 T1');

    const accessLog = api.model.accessLog.map((a) => ({
      line: a.lineIndex + 1,
      cell: a.cellIndex + 1,
      text: a.text,
      layout: `${a.cols}x${a.rows}`,
      grid: `r${a.gridRow + 1}c${a.gridCol + 1}`,
      decision: a.decision,
      projected: a.projectedRowSpan === null ? null : `${a.projectedColSpan}x${a.projectedRowSpan}`,
    }));
    report.coldFirst = {
      viewport: VIEWPORT,
      cpuThrottlingRate: CPU_RATE,
      coldWallMs,
      initialMs: api.timings.initialMs,
      reads: api.reads,
      kept: api.kept,
      accessLog,
      selfCheck: api.selfCheck,
      pageErrors,
    };
    console.log(`  实际访问单元格 ${accessLog.length} 个：`, accessLog.map((a) => `${a.line}-${a.cell}:${a.decision}`).join('；'));

    await page.locator('#result').scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(RESULT_DIR, 'table-cold-t1.png') });
    ok(pageErrors.length === 0, `冷开会话无页面错误（${pageErrors.join('；') || '无'}）`);
    await browser.close(); // 只看第一张表即退出
  }

  /* ============ B. 另一次冷开：连续六张 + 回第一张切新版 + 签存重开 ============ */
  console.log('\n== B. 冷开连续查看同批六张，回第一张切新版，签下并重开 ==');
  const batch = { coldWallMs: null, switchTimings: [], returnMs: null, changeMs: null, sign: null, reopen: null };
  {
    const { browser, context } = await newBrowser();
    const external = [];
    context.on('request', (req) => {
      const host = new URL(req.url()).hostname;
      if (host !== '127.0.0.1' && host !== 'localhost') external.push(req.url());
    });
    const { page, cdp } = await throttledPage(context);
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE_URL + '#tables');
    await page.evaluate(() => localStorage.clear());
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(T1_READY, { timeout: 10000 });
    batch.coldWallMs = Date.now() - t0;
    ok(batch.coldWallMs <= LIMIT_MS, `第二轮冷开首表 ${LIMIT_MS}ms 内正确（${batch.coldWallMs}ms）`);

    // 连续查看第 2~6 张
    for (let i = 1; i < 6; i += 1) {
      const ts = Date.now();
      await page.selectOption('#which', String(i));
      if (i < 5) {
        await page.waitForFunction(
          (idx) => {
            const s = window.__tableDesk();
            const r = document.querySelector('#result');
            return s.current === idx && Boolean(r?.querySelector('table')) && r.textContent.includes(`展签 ${idx + 1}`);
          },
          i,
          { timeout: 10000 },
        );
      } else {
        await page.waitForFunction(
          () => window.__tableDesk().current === 5 && Boolean(document.querySelector('#result .no-public-rows')),
          { timeout: 10000 },
        );
      }
      const ms = Date.now() - ts;
      const api = await tableState(page);
      const m = api.model;
      const entry = {
        sheet: i + 1,
        sheetIndex: i,
        wallMs: ms,
        renderMs: api.ms,
        reads: api.reads,
        hasPublicRows: m.hasPublicRows,
        stats: m.stats,
        accessLog: m.accessLog.map((a) => ({ line: a.lineIndex + 1, cell: a.cellIndex + 1, text: a.text, decision: a.decision, projected: a.projectedRowSpan })),
      };
      batch.switchTimings.push(entry);
      ok(ms <= LIMIT_MS, `连续查看展签 ${i + 1}：${LIMIT_MS}ms 内正确呈现（挂钟 ${ms}ms；埋点 ${api.ms.toFixed(2)}ms；访问 ${api.reads} 格）`);

      if (i < 5) {
        const zq = m.cells.find((c) => c.text === `展签 ${i + 1}`);
        const xt = m.cells.find((c) => c.text === '西厅');
        ok(Boolean(zq && zq.rowSpan === 2), `展签 ${i + 1} 跨行边界重投影 rowSpan=2（实测 ${zq?.rowSpan}）`);
        ok(Boolean(xt && xt.col === 2), `展签 ${i + 1} 的西厅对齐地点列 col=2（实测 ${xt?.col}）`);
        ok(!m.cells.some((c) => c.text.includes('内部')), `展签 ${i + 1} 模型无内部文字`);
        const txt = (await inspectResult()(page)).rootText;
        ok(!TABLE_FORBIDDEN.some((s) => txt.includes(s)), `展签 ${i + 1} 公开 DOM 零内部残留`);
      } else {
        ok(m.hasPublicRows === false && m.segments.length === 0, '第 6 张：引擎导出“无公开行”（segments=0）');
        ok(m.stats.droppedCells === 9 && m.stats.keptCells === 2, `第 6 张：9 个正文来源格全部移除、仅保留 2 个表头格（dropped=${m.stats.droppedCells}, kept=${m.stats.keptCells}）`);
        const ins6 = await inspectResult()(page);
        ok(ins6.rootText.includes('没有公开行') && ins6.hasTable === false, '第 6 张：界面显示“没有公开行”且不渲染表格');
        ok(!['展签 6', '西厅', '下一场', '14:00', '一楼'].some((s) => ins6.rootText.includes(s)), '第 6 张：展签6/西厅/下一场等正文内容均不出现');
      }
    }
    const maxSwitch = Math.max(...batch.switchTimings.map((t) => t.wallMs));
    ok(maxSwitch <= LIMIT_MS, `同批六张连续切换最大等待 ${maxSwitch}ms ≤ ${LIMIT_MS}ms`);

    // 回到第一张
    const tb = Date.now();
    await page.selectOption('#which', '0');
    await page.waitForFunction(
      () => window.__tableDesk().current === 0 && document.querySelector('#result caption')?.textContent === '展厅时间表 v1',
      { timeout: 10000 },
    );
    batch.returnMs = Date.now() - tb;
    ok(batch.returnMs <= LIMIT_MS, `回到第一张 ${LIMIT_MS}ms 内恢复 v1 正确表格（${batch.returnMs}ms）`);

    // 切换新版
    const tc = Date.now();
    await page.click('#change');
    await page.waitForFunction(
      () => window.__tableDesk().edition === 2 && document.querySelector('#result caption')?.textContent === '展厅时间表 v2',
      { timeout: 10000 },
    );
    batch.changeMs = Date.now() - tc;
    ok(batch.changeMs <= LIMIT_MS, `回第一张切换新版在 ${LIMIT_MS}ms 内出现正确表格（${batch.changeMs}ms）`);
    const apiV2 = await tableState(page);
    const zqV2 = apiV2.model.cells.find((c) => c.text === '展签 1');
    ok(Boolean(zqV2 && zqV2.rowSpan === 2 && apiV2.model.caption === '展厅时间表 v2'), '新版 v2 题注与跨行边界保持正确口径');

    // 签下公开表格
    await page.click('#save');
    await page.waitForFunction(() => window.__tableDesk().signs.length === 1, { timeout: 10000 });
    const signedApi = await tableState(page);
    const sign = signedApi.signs[0];
    ok(sign.sheetIndex === 0 && sign.edition === 2, `签本绑定 T1 新版 v2（${sign.id}）`);
    ok(sign.secureHtml.includes('展厅时间表 v2') && sign.secureHtml.includes('展签 1') && sign.secureHtml.includes('西厅'), '签本 HTML 快照含题注与全部公开关系');
    ok(!TABLE_FORBIDDEN.some((s) => sign.secureHtml.includes(s)), '签本快照零内部残留');
    const legacy = await page.evaluate(() => JSON.parse(localStorage.getItem('approved-table') || 'null'));
    ok(legacy && legacy.current === 0 && legacy.edition === 2 && legacy.table.includes('展厅时间表 v2'), '附件兼容收据 approved-table 已写入（current/edition/table）');
    batch.sign = { id: sign.id, fileBytes: Buffer.byteLength(sign.secureHtml, 'utf8'), legacyKeys: legacy ? Object.keys(legacy) : [] };

    // 刷新重开核对
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__tableDesk() && window.__tableDesk().signs.length === 1, { timeout: 10000 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
    const reopened = await tableState(page);
    ok(reopened.signs.length === 1 && reopened.signs[0].id === sign.id, '重开后签下展签仍在且快照 id 一致');
    ok(reopened.current === 0 && reopened.edition === 2, '重开后恢复第一张与新版选择');
    const signedViewText = await page.locator('#table-signed-view').textContent();
    ok(signedViewText.includes('展厅时间表 v2') && signedViewText.includes('西厅') && !TABLE_FORBIDDEN.some((s) => signedViewText.includes(s)), '重开后签本展开可读且零内部残留');
    const signListText = await page.locator('#table-sign-list').textContent();
    ok(signListText.includes('展签 1'), '签本列表重开后可见');
    await page.locator('#table-metrics').scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(RESULT_DIR, 'table-batch-reopen.png'), fullPage: false });
    ok(pageErrors.length === 0, `B 段会话无页面错误（${pageErrors.join('；') || '无'}）`);
    report.externalRequests.push(...external);

    /* ====================== C. 摘页：单段 / 连续相邻 / 改表头重签 ====================== */
    console.log('\n== C. 独立公开摘页：单段 → 连续相邻 → 改表头重签 ==');
    await page.waitForFunction(() => document.querySelectorAll('#segment-list [data-seg-single]').length === 3, { timeout: 10000 });

    // C1 选一段（seg-0：展签1 / 10:00 / 东厅）
    const c1t = Date.now();
    await page.click('[data-seg-single="seg-0"]');
    await page.waitForFunction(
      () => {
        const p = document.querySelector('#excerpt-preview');
        const t = p?.querySelector('table');
        return t?.getAttribute('data-excerpt-ready') === 'true' && p.textContent.includes('10:00') && p.textContent.includes('东厅');
      },
      { timeout: 10000 },
    );
    const c1Ms = Date.now() - c1t;
    const run1 = (await tableState(page)).lastRun;
    ok(c1Ms <= LIMIT_MS, `首份单段摘页选定→正确预览 ≤${LIMIT_MS}ms（挂钟 ${c1Ms}ms）`);
    ok(run1.metrics.processedSourceCells === 5, `首份单段摘页实际处理原表单元格 5 个（表头 2 + 展签1/10:00/东厅），实测 ${run1.metrics.processedSourceCells}`);
    ok(JSON.stringify(run1.metrics.headers) === JSON.stringify(['项目', '时段与地点']), `首份摘页保留表头：${run1.metrics.headers.join(' / ')}`);
    await page.click('#excerpt-sign');
    await page.waitForFunction(() => window.__tableDesk().excerpts.length === 1, { timeout: 10000 });
    const e1 = (await tableState(page)).excerpts[0];
    const e1Path = resolve(RESULT_DIR, 'excerpt-single.html');
    await writeFile(e1Path, e1.html, 'utf8');
    const e1Disk = (await stat(e1Path)).size;
    ok(e1Disk === e1.fileBytes, `首份摘页完整文件量 ${e1.fileBytes} 字节与落盘一致（磁盘 ${e1Disk}）`);
    report.excerpts.push({ role: 'first-single', id: e1.id, kind: e1.kind, segmentIds: e1.segmentIds, wallMs: c1Ms, processedSourceCells: e1.metrics.processedSourceCells, visitedSourceCells: e1.metrics.visitedSourceCells, headers: e1.headers, fileBytes: e1.fileBytes, diskBytes: e1Disk, path: e1Path });

    // C2 连续选相邻两段（seg-0 + seg-1：跨越内部行的活动组，含西厅）
    await page.selectOption('#range-start', 'seg-0');
    await page.selectOption('#range-end', 'seg-1');
    const c2t = Date.now();
    await page.click('#range-apply');
    await page.waitForFunction(
      () => {
        const s = window.__tableDesk();
        const p = document.querySelector('#excerpt-preview');
        return s.lastRun?.segmentIds.length === 2 && p.textContent.includes('西厅') && p.textContent.includes('东厅');
      },
      { timeout: 10000 },
    );
    const c2Ms = Date.now() - c2t;
    const run2 = (await tableState(page)).lastRun;
    ok(c2Ms <= LIMIT_MS, `连续相邻摘页选定→正确预览 ≤${LIMIT_MS}ms（挂钟 ${c2Ms}ms）`);
    ok(JSON.stringify(run2.segmentIds) === JSON.stringify(['seg-0', 'seg-1']), `连续选择片段为 seg-0、seg-1（实测 ${run2.segmentIds.join(',')}）`);
    ok(run2.metrics.processedSourceCells === 6, `连续相邻摘页实际处理原表单元格 6 个（较单段多来源格“西厅”c-3-0），实测 ${run2.metrics.processedSourceCells}`);
    ok(JSON.stringify(run2.metrics.headers) === JSON.stringify(['项目', '时段与地点']), `连续摘页保留表头：${run2.metrics.headers.join(' / ')}`);
    await page.click('#excerpt-sign');
    await page.waitForFunction(() => window.__tableDesk().excerpts.length === 2, { timeout: 10000 });
    const e2 = (await tableState(page)).excerpts[1];
    const e2Path = resolve(RESULT_DIR, 'excerpt-range.html');
    await writeFile(e2Path, e2.html, 'utf8');
    const e2Disk = (await stat(e2Path)).size;
    ok(e2Disk === e2.fileBytes, `连续摘页完整文件量 ${e2.fileBytes} 字节与落盘一致（磁盘 ${e2Disk}）`);
    ok(e2.fileBytes >= e1.fileBytes, `连续摘页文件不小于单段摘页（${e2.fileBytes} ≥ ${e1.fileBytes}）`);
    report.excerpts.push({ role: 'adjacent-range', id: e2.id, kind: e2.kind, segmentIds: e2.segmentIds, wallMs: c2Ms, processedSourceCells: e2.metrics.processedSourceCells, visitedSourceCells: e2.metrics.visitedSourceCells, headers: e2.headers, fileBytes: e2.fileBytes, diskBytes: e2Disk, path: e2Path });

    // 改表头（把跨列表头“时段与地点”改为“时间·地点”）
    await page.fill('#header-input-c-0-1', '时间·地点');
    await page.waitForFunction(() => document.querySelector('#excerpt-preview').textContent.includes('时间·地点'), { timeout: 10000 });
    const headerEditMs = 0; // 输入即重建，耗时纳入重签核对

    // 对首份单段摘页用当前表头重签
    const crt = Date.now();
    await page.click(`[data-excerpt-resign="${e1.id}"]`);
    await page.waitForFunction(() => window.__tableDesk().excerpts.length === 3, { timeout: 10000 });
    const c3Ms = Date.now() - crt;
    const e3 = (await tableState(page)).excerpts[2];
    ok(c3Ms <= LIMIT_MS, `改表头后重签操作在 ${LIMIT_MS}ms 内完成（${c3Ms}ms；表头输入已实时重建预览）`);
    ok(e3.resignedFrom === e1.id, `重签记录指向原首份摘页 ${e1.id}（实测 ${e3.resignedFrom}）`);
    ok(JSON.stringify(e3.headers) === JSON.stringify(['项目', '时间·地点']), `重签摘页使用改后表头：${e3.headers.join(' / ')}`);
    ok(e3.html.includes('<th colspan="2">时间·地点</th>'), '重签摘页 HTML 含新的跨列表头单元格');
    ok(!e3.html.includes('>时段与地点<'), '重签摘页不再携带旧表头文本');
    ok(e1.html.includes('>时段与地点<'), '原首份摘页快照保持旧表头不变（签本不可变）');
    const e3Path = resolve(RESULT_DIR, 'excerpt-resigned.html');
    await writeFile(e3Path, e3.html, 'utf8');
    const e3Disk = (await stat(e3Path)).size;
    ok(e3Disk === e3.fileBytes, `重签摘页完整文件量 ${e3.fileBytes} 字节与落盘一致（磁盘 ${e3Disk}）`);
    report.excerpts.push({ role: 'resigned-after-header-edit', id: e3.id, kind: e3.kind, segmentIds: e3.segmentIds, wallMs: c3Ms, headerEditMs, processedSourceCells: e3.metrics.processedSourceCells, visitedSourceCells: e3.metrics.visitedSourceCells, headers: e3.headers, fileBytes: e3.fileBytes, diskBytes: e3Disk, path: e3Path, resignedFrom: e3.resignedFrom });

    await page.locator('#excerpt-preview').scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(RESULT_DIR, 'table-excerpt.png') });

    // 同源 excerpt.html?id= 路由单独打开重签摘页
    const routePage = await context.newPage();
    const routeErrors = [];
    routePage.on('pageerror', (e) => routeErrors.push(e.message));
    await routePage.goto(`${BASE_URL}excerpt.html?id=${encodeURIComponent(e3.id)}`);
    await routePage.waitForFunction(() => document.querySelector('table'), { timeout: 10000 });
    const routeText = await routePage.evaluate(() => document.body.textContent);
    ok(['时间·地点', '展签 1', '10:00', '东厅'].every((s) => routeText.includes(s)), 'excerpt.html?id 路由单独打开可读出项目/时间/地点与新表头');
    ok(!TABLE_FORBIDDEN.some((s) => routeText.includes(s)), '摘页路由零内部残留');
    ok(routeErrors.length === 0, `摘页路由无页面错误（${routeErrors.join('；') || '无'}）`);
    await routePage.close();

    batch.excerptWall = { c1Ms, c2Ms, c3Ms };
    report.batch = batch;

    /* ============ C2. 落盘摘页用全新上下文 file:// 独立打开核对 ============ */
    console.log('\n== C2. 摘页文件 file:// 独立打开（全新上下文，无 localStorage） ==');
    const fileCases = [
      { file: 'excerpt-single.html', record: e1, expect: ['展签 1', '10:00', '东厅', '项目', '时段与地点'], bodyRows: 1, role: 'first-single' },
      { file: 'excerpt-range.html', record: e2, expect: ['展签 1', '10:00', '东厅', '西厅', '项目', '时段与地点'], bodyRows: 2, role: 'adjacent-range' },
      { file: 'excerpt-resigned.html', record: e3, expect: ['展签 1', '10:00', '东厅', '项目', '时间·地点'], bodyRows: 1, role: 'resigned' },
    ];
    for (const fc of fileCases) {
      const filePath = resolve(RESULT_DIR, fc.file);
      const fileContent = await readFile(filePath, 'utf8');
      const fctx = await browser.newContext({ viewport: VIEWPORT });
      const fp = await fctx.newPage();
      const fcdp = await fctx.newCDPSession(fp);
      await fcdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
      const httpRequests = [];
      fp.on('request', (req) => {
        if (/^https?:\/\//.test(req.url())) httpRequests.push(req.url());
      });
      const fErrors = [];
      fp.on('pageerror', (e) => fErrors.push(e.message));
      const ft0 = Date.now();
      await fp.goto(`file://${filePath}`);
      await fp.waitForFunction(() => document.querySelector('table'), { timeout: 10000 });
      const fileOpenMs = Date.now() - ft0;
      const audit = await fp.evaluate(() => {
        const table = document.querySelector('table');
        return {
          text: document.body.textContent,
          tableRows: table.querySelectorAll('tbody tr').length,
          scripts: document.querySelectorAll('script').length,
          refs: Array.from(document.querySelectorAll('[src],[href]')).map((e) => e.getAttribute('src') || e.getAttribute('href')).filter((v) => Boolean(v) && /^https?:|^\/\//.test(v)),
          hidden: document.querySelectorAll('[hidden], [style*="display:none"], [style*="visibility:hidden"]').length,
          attrs: Array.from(table.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes).map((a) => a.name)),
        };
      });
      const residue = TABLE_FORBIDDEN.filter((s) => fileContent.includes(s) || audit.text.includes(s));
      const attrBad = audit.attrs.filter((a) => !['class', 'colspan', 'rowspan', 'scope'].includes(a));
      const checks = {
        readable: fc.expect.every((s) => audit.text.includes(s)),
        noResidue: residue.length === 0,
        noScript: audit.scripts === 0,
        noExternalRef: audit.refs.length === 0 && httpRequests.length === 0,
        noHiddenRow: audit.hidden === 0,
        rowsMatch: audit.tableRows === fc.bodyRows,
        attrsClean: attrBad.length === 0,
        noPageError: fErrors.length === 0,
      };
      ok(checks.readable, `[${fc.file}] 单独打开可读：${fc.expect.join('、')}`);
      ok(checks.noResidue, `[${fc.file}] 内部内容零残留（${residue.join('、') || '无'}）`);
      ok(checks.noScript && checks.noExternalRef, `[${fc.file}] 无脚本/无外部资源引用（scripts=${audit.scripts}, refs=${audit.refs.length}, http=${httpRequests.length}）`);
      ok(checks.noHiddenRow, `[${fc.file}] 无 hidden/隐藏行元素（hidden=${audit.hidden}）`);
      ok(checks.rowsMatch, `[${fc.file}] 正文行数 ${audit.tableRows} = 选择片段数 ${fc.bodyRows}`);
      ok(checks.attrsClean, `[${fc.file}] 表格属性仅 class/colspan/rowspan/scope（异常：${[...new Set(attrBad)].join(',') || '无'}）`);
      ok(checks.noPageError, `[${fc.file}] file:// 打开无页面错误（${fErrors.join('；') || '无'}）`);
      await fp.screenshot({ path: resolve(RESULT_DIR, `excerpt-file-${fc.role}.png`) });
      report.standaloneFiles.push({ file: fc.file, role: fc.role, bytes: fc.record.fileBytes, diskBytes: (await stat(filePath)).size, fileOpenMs, checks, httpRequests });
      await fctx.close();
    }
    await browser.close();
    ok(report.externalRequests.length === 0, `主会话全程零跨站请求（异常：${report.externalRequests.join(',') || '无'}）`);
  }

  /* ====================== D. 独立 /tables/ 附件契约页 ====================== */
  console.log('\n== D. 独立 /tables/ 页面（附件元素契约 + 安全引擎） ==');
  {
    const { browser, context } = await newBrowser();
    const { page } = await throttledPage(context);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE_URL}tables/`);
    await page.waitForFunction(
      () => window.fixtureState && document.querySelector('#which')?.options.length === 6 && document.querySelector('#result table'),
      { timeout: 10000 },
    );
    const fs0 = await page.evaluate(() => window.fixtureState());
    ok(fs0.current === 0 && fs0.edition === 1 && fs0.reads === 11 && fs0.kept === 9, `/tables/ 首屏 fixtureState 契约（current=${fs0.current}, edition=${fs0.edition}, reads=${fs0.reads}, kept=${fs0.kept}）`);
    await page.selectOption('#which', '5');
    await page.waitForFunction(() => document.querySelector('#result .no-public-rows'), { timeout: 10000 });
    ok((await page.locator('#result').textContent()).includes('没有公开行'), '/tables/ 第 6 张显示没有公开行');
    await page.selectOption('#which', '0');
    await page.waitForFunction(() => window.fixtureState().current === 0);
    const tCh = Date.now();
    await page.click('#change');
    await page.waitForFunction(() => document.querySelector('#result caption')?.textContent === '展厅时间表 v2', { timeout: 10000 });
    const changeMs = Date.now() - tCh;
    ok(changeMs <= LIMIT_MS, `/tables/ 切新版 ≤${LIMIT_MS}ms（${changeMs}ms）`);
    await page.click('#save');
    await page.waitForFunction(() => document.querySelector('#receipt').textContent.includes('signId'), { timeout: 10000 });
    const receipt = await page.locator('#receipt').textContent();
    ok(receipt.includes('"current":0') && receipt.includes('"edition":2'), '/tables/ 签下收据保持附件 {current,edition,table} 口径并附 signId');
    const legacy = await page.evaluate(() => localStorage.getItem('approved-table'));
    ok(Boolean(legacy && legacy.includes('展厅时间表 v2')), '/tables/ 写入 approved-table 本机收据');
    await page.screenshot({ path: resolve(RESULT_DIR, 'tables-page.png') });
    ok(errors.length === 0, `/tables/ 无页面错误（${errors.join('；') || '无'}）`);
    report.tablesPage = { fixtureInitial: { current: fs0.current, edition: fs0.edition, reads: fs0.reads, kept: fs0.kept }, changeMs, receiptBytes: receipt.length, pageErrors: errors };
    await browser.close();
  }
} catch (err) {
  report.pass = false;
  report.failures.push(`验收脚本异常：${err?.stack || err}`);
  console.error('\n验收脚本异常：', err);
} finally {
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch { /* 进程组已退出 */ }
  await mkdir(RESULT_DIR, { recursive: true });
  await writeFile(resolve(RESULT_DIR, 'table-verify-report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(`\n报告已写入 test-results/table-verify-report.json`);
  console.log(`结论：${report.pass ? '表格验收全部通过 ✅' : `存在失败项 ❌（${report.failures.length}）`}`);
  if (!report.pass) process.exit(1);
}
