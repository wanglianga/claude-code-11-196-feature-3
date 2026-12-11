/**
 * 安全表格工作台的本地持久化：
 * - 表格展签签名记录（每张安全表签下的公开 HTML 快照）；
 * - 独立公开摘页记录（含完整自包含 HTML 文件，可单独打开/下载）；
 * - 工作台状态（当前表、新版修订、表头覆盖、最近计量）。
 * 另写一份与复现附件 tables/app.js 兼容的 `approved-table` 收据。
 * 全部保存在浏览器 localStorage，无后端、无账号。
 */
import type { ExcerptMetrics } from './tableEngine';

export interface TableSignRecord {
  id: string;
  sheetIndex: number;
  sheetId: string;
  sheetName: string;
  edition: number;
  caption: string;
  /** 签下时的安全公开表格 HTML（不含来稿属性） */
  secureHtml: string;
  sourceCells: number;
  keptCells: number;
  signedAt: string;
}

export interface ExcerptRecord {
  id: string;
  sheetIndex: number;
  sheetId: string;
  sheetName: string;
  edition: number;
  kind: 'single' | 'range';
  segmentIds: string[];
  segmentLabels: string[];
  headerOverrides: Record<string, string>;
  headers: string[];
  /** 完整独立摘页文档（<!doctype html>…，内联样式、无脚本、无外部资源） */
  html: string;
  /** 完整文件的 UTF-8 字节数（与落盘文件大小一致） */
  fileBytes: number;
  metrics: ExcerptMetrics;
  createdAt: string;
  /** 若是“改表头后重签”，指向原摘页 id */
  resignedFrom?: string;
}

export interface TableDeskState {
  current: number;
  edition: number;
  headerOverrides: Record<string, string>;
  signs: TableSignRecord[];
  excerpts: ExcerptRecord[];
  timings: {
    initialMs: number | null;
    lastSwitchMs: number | null;
    lastChangeMs: number | null;
    lastExcerptMs: number | null;
  };
}

const STATE_KEY = 'library-table-desk:v1';
const LEGACY_RECEIPT_KEY = 'approved-table';

export const EMPTY_TABLE_STATE: TableDeskState = {
  current: 0,
  edition: 1,
  headerOverrides: {},
  signs: [],
  excerpts: [],
  timings: { initialMs: null, lastSwitchMs: null, lastChangeMs: null, lastExcerptMs: null },
};

export function loadTableState(): TableDeskState {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return structuredClone(EMPTY_TABLE_STATE);
    const parsed = JSON.parse(raw) as Partial<TableDeskState>;
    return {
      current: Number.isInteger(parsed.current) && Number(parsed.current) >= 0 ? Number(parsed.current) : 0,
      edition: parsed.edition === 2 ? 2 : 1,
      headerOverrides:
        parsed.headerOverrides && typeof parsed.headerOverrides === 'object' ? parsed.headerOverrides : {},
      signs: Array.isArray(parsed.signs) ? parsed.signs : [],
      excerpts: Array.isArray(parsed.excerpts) ? parsed.excerpts : [],
      timings: {
        initialMs: parsed.timings?.initialMs ?? null,
        lastSwitchMs: parsed.timings?.lastSwitchMs ?? null,
        lastChangeMs: parsed.timings?.lastChangeMs ?? null,
        lastExcerptMs: parsed.timings?.lastExcerptMs ?? null,
      },
    };
  } catch {
    return structuredClone(EMPTY_TABLE_STATE);
  }
}

export function saveTableState(state: TableDeskState): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // 配额/存储不可用时退化为内存态，不阻塞签发
  }
}

/** 附件兼容收据：{current, edition, table}（table 为公开表格 innerHTML） */
export function writeLegacyReceipt(current: number, edition: number, tableHtml: string): void {
  try {
    localStorage.setItem(
      LEGACY_RECEIPT_KEY,
      JSON.stringify({ current, edition, table: tableHtml, signedAt: new Date().toISOString() }),
    );
  } catch {
    // ignore
  }
}

export function readLegacyReceipt(): { current?: number; edition?: number; table?: string } | null {
  try {
    const raw = localStorage.getItem(LEGACY_RECEIPT_KEY);
    return raw ? (JSON.parse(raw) as { current?: number; edition?: number; table?: string }) : null;
  } catch {
    return null;
  }
}

/** 供 excerpt.html 独立入口按 id 读取摘页记录 */
export function loadExcerptById(id: string): ExcerptRecord | null {
  const state = loadTableState();
  return state.excerpts.find((e) => e.id === id) ?? null;
}
