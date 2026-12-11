/**
 * 安全表格样本：六张合成的“展厅活动时间表”来稿。
 *
 * 结构与复现附件 /task-input/fixture.zip 中 public/tables/app.js 的六张表一一对应：
 * - 第 0 行是表头：`项目`（1×1）与 `时段与地点`（colSpan=2，跨“时间/地点”两列）；
 * - 每张表第 1 行是公开活动行，首格 `展签 N` 声明 rowSpan=3，
 *   跨过第 2 行（内部行）与第 3 行（公开的 `西厅` 行）；
 * - 第 2 行是内部行：`内部：序号 4` 声明 rowSpan=2（起点即内部行，
 *   其跨度伸进第 3 行的时间列槽位），另有 `内部：记录`；
 * - 第 3、4 行在附件前 5 张中为公开行（`西厅` / `下一场 14:00 一楼`），
 *   第 6 张在附件朴素页里被直接短路为“没有公开行”。
 *
 * 本工程把第 6 张实现为“整表正文均为馆内工作人员安排”的无公开行标本：
 * 安全引擎按 internal 标记真实导出空公开表，而不是靠下标硬编码。
 *
 * 单元格上的 attrs / 表级 tableAttrs 是原稿携带的“非表格语义”属性
 * （旧编辑器布局、事件、内联样式等），安全转换只解释 cols/rows 两类
 * 馆方支持的表格布局含义，其余属性与附带交互一律不进入公开表格。
 * 所有“内部”词句均为虚构。
 */

export interface TableCellSeed {
  text: string;
  /** 原稿 colSpan：仅这一种跨列含义会被解释 */
  cols: number;
  /** 原稿 rowSpan：仅这一种跨行含义会被解释 */
  rows: number;
  /** 原稿附带的其他属性（样式/旧布局标记/事件等），安全输出一律不继承 */
  attrs?: Record<string, string>;
}

export interface TableLine {
  /** 表头行（渲染为 th，进入 thead） */
  heading?: boolean;
  /** 内部行：工作人员安排，整行及其文字移除 */
  internal?: boolean;
  cells: TableCellSeed[];
}

export interface TableSheet {
  id: string;
  /** 下拉与签本上的材料名，与附件选项一致：展签 1 … 展签 6 */
  name: string;
  /** 题注主体；题注完整文案为 `${captionBase} v${edition}` */
  captionBase: string;
  lines: TableLine[];
  /** 原稿 <table> 上携带的非语义属性，仅出现在馆员源码视图 */
  tableAttrs?: Record<string, string>;
}

function makeSheet(i: number): TableSheet {
  const isEmptyPublicCase = i === 5;
  return {
    id: `T${i + 1}`,
    name: `展签 ${i + 1}`,
    captionBase: '展厅时间表',
    tableAttrs: {
      'data-submission': 'old-table-editor',
      onmouseover: "window.__tableProbe='raw-manuscript'",
      'data-editor-version': 'legacy-3',
    },
    lines: [
      {
        heading: true,
        cells: [
          { text: '项目', cols: 1, rows: 1 },
          {
            text: '时段与地点',
            cols: 2,
            rows: 1,
            attrs: { 'data-header-layout': 'span-two-columns', style: 'font-weight:700' },
          },
        ],
      },
      {
        // 第 6 张的这一行同样属于馆内安排，故整表没有任何公开数据行
        internal: isEmptyPublicCase,
        cells: [
          {
            text: `展签 ${i + 1}`,
            cols: 1,
            rows: 3,
            attrs: { 'data-old-layout': 'rowspan-3', style: 'vertical-align:middle;background:#f5f0d8' },
          },
          { text: '10:00', cols: 1, rows: 1 },
          { text: '东厅', cols: 1, rows: 1 },
        ],
      },
      {
        internal: true,
        cells: [
          {
            text: '内部：序号 4',
            cols: 1,
            rows: 2,
            attrs: { 'data-staff-layout': 'rowspan-internal', style: 'background:#f7e9e3' },
          },
          { text: '内部：记录', cols: 1, rows: 1 },
        ],
      },
      {
        internal: isEmptyPublicCase,
        cells: [{ text: '西厅', cols: 1, rows: 1 }],
      },
      {
        internal: isEmptyPublicCase,
        cells: [
          { text: '下一场', cols: 1, rows: 1 },
          { text: '14:00', cols: 1, rows: 1 },
          { text: '一楼', cols: 1, rows: 1 },
        ],
      },
    ],
  };
}

/** 同批六张样本表（冷开第一张；验收时连续看完六张） */
export const TABLE_SHEETS: TableSheet[] = Array.from({ length: 6 }, (_, i) => makeSheet(i));

/** 公开输出中绝不允许出现的内部/停用词句（验收零残留扫描用） */
export const TABLE_FORBIDDEN = [
  '内部',
  '序号 4',
  '内部：记录',
  '工作人员安排',
  '__tableProbe',
  'old-table-editor',
];
