import { statSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { StringDecoder } from "node:string_decoder";
import { Worker } from "node:worker_threads";
import {
  buildThreadRowsQuery,
  buildTurnRowsQuery,
  filterCachedThreadRows,
  filterCachedTurnRows,
  mapThreadRow,
  mapTurnRow,
  nonNegInt,
  normalizeModelId,
  type SqlQueryPlan,
  type ThreadRow,
  type TurnRecord,
} from "./codex-app-usage-sql.js";
import { SELECTION_SIDE_CHAT_THREAD_SOURCE } from "./selection-side-chat.js";

// 行形状与纯 SQL 计划已拆到 codex-app-usage-sql.ts（max-lines）；既有消费方仍从本入口拿类型。
export type { ThreadRow, TurnRecord } from "./codex-app-usage-sql.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export interface TokenBreakdown {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  requestCount: number;
}

export interface UsageEventSample extends TokenBreakdown {
  timestampMs: number;
  modelId: string | null;
}

/** DB 文件指纹：主库 `mtimeMs`/`size` 叠加 `-wal`，任一写入都会让内存缓存立即失效 */
export interface DbFingerprint {
  mtimeMs: number;
  size: number;
}

export interface ThreadRowsReadOptions {
  /** `> 0` 时把时间窗下推到 SQL `WHERE`；`<= 0`（`all`）读全表并写入全表内存缓存 */
  sinceMs?: number;
  /** 窗口内存在 turn 的线程 id；即使 `threads.updated_at` 陈旧也必须保留，避免漏统计 */
  activeThreadIds?: ReadonlySet<string>;
  /** 调用方已算好的指纹；传入后本函数不再重复 stat，保证同一次查询用同一份指纹 */
  fingerprint?: DbFingerprint | null;
}

export interface TurnRowsReadOptions {
  /** `> 0` 时把时间窗下推到 SQL `WHERE`；`<= 0`（`all`）读全表并写入全表内存缓存 */
  sinceMs?: number;
  untilMs?: number;
  fingerprint?: DbFingerprint | null;
}

export interface DbRowsReadResult<T> {
  rows: T[];
  fingerprint: DbFingerprint | null;
}
/** 只读诊断计数：用于验证时间窗 DB 过滤、全表缓存命中与 rollout 解析读盘次数 */
export interface UsageStoreCounters {
  stateDbFullCacheHits: number;
  historyDbFullCacheHits: number;
  sqliteWorkerQueries: number;
  sqliteMainThreadQueries: number;
  rolloutParses: number;
  rolloutCacheHits: number;
}

interface ParsedRolloutUsage {
  forked: boolean;
  samples: UsageEventSample[];
  turnTimestampsMs: number[];
}

interface RolloutCacheEntry {
  mtimeMs: number;
  size: number;
  usage: ParsedRolloutUsage;
}

// 修复原因：旧上限 512 在「几千个历史线程顺序扫描 all」时，同一轮查询就会把自己刚写入的条目
// 全部挤出去（顺序访问下 LRU 互相驱逐 / cache thrashing），导致下一次 all 又全量重新解析 rollout。
// 这里提升到有界大容量，覆盖大历史工作集；仍然有界，避免长期运行无上限增长。
const ROLLOUT_PARSE_CACHE_LIMIT = 16_384;
const ROLLOUT_STREAM_THRESHOLD_BYTES = 4 * 1024 * 1024;
const ROLLOUT_STREAM_CHUNK_BYTES = 256 * 1024;
/** 主线程时间片：超过该耗时就让出事件循环，把 usage 查询期间的 event-loop lag 限制在该量级 */
export const EVENT_LOOP_YIELD_SLICE_MS = 5;
/** worker 单次 SQLite 查询超时；超时按 worker 卡死处理：终止并回退主线程同步读取，保证结果正确 */
const SQLITE_READER_QUERY_TIMEOUT_MS = 10_000;
const rolloutParseCache = new Map<string, RolloutCacheEntry>();
const rolloutParseInFlight = new Map<string, Promise<ParsedRolloutUsage>>();
let stateDbCache: { path: string; mtimeMs: number; size: number; rows: ThreadRow[] } | null = null;
let historyDbCache: { path: string; mtimeMs: number; size: number; rows: TurnRecord[] } | null =
  null;

const usageStoreCounters: UsageStoreCounters = {
  stateDbFullCacheHits: 0,
  historyDbFullCacheHits: 0,
  sqliteWorkerQueries: 0,
  sqliteMainThreadQueries: 0,
  rolloutParses: 0,
  rolloutCacheHits: 0,
};

export function readUsageStoreCounters(): UsageStoreCounters {
  return { ...usageStoreCounters };
}

/** 让出事件循环一个宏任务（`setImmediate`），避免大批量遍历占满微任务队列饿死 stdio 消息 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * 把 `-wal` 折进指纹，但**空 WAL 必须忽略**。
 * 修复原因：SQLite 只读连接会在库旁创建 0 字节 `-wal`，若把空 WAL 的 mtime 算进指纹会导致缓存自失效；
 * 真实写入会使 WAL 非空或更新主库 mtime，因此仅折入 `wal.size > 0`。
 */
function foldWalIntoFingerprint(
  fingerprint: DbFingerprint,
  wal: { mtimeMs: number; size: number } | null,
): DbFingerprint {
  if (!wal || wal.size <= 0) return fingerprint;
  return { mtimeMs: Math.max(fingerprint.mtimeMs, wal.mtimeMs), size: fingerprint.size + wal.size };
}

function dbFileFingerprint(dbPath: string): DbFingerprint | null {
  try {
    const main = statSync(dbPath);
    let wal: { mtimeMs: number; size: number } | null = null;
    try {
      wal = statSync(`${dbPath}-wal`);
    } catch {}
    return foldWalIntoFingerprint({ mtimeMs: main.mtimeMs, size: main.size }, wal);
  } catch {
    return null;
  }
}

/** 异步读取主库 + 非空 WAL 指纹，避免在命中缓存前先阻塞主线程做同步 stat */
export async function readDbFingerprint(dbPath: string): Promise<DbFingerprint | null> {
  try {
    const main = await stat(dbPath);
    let wal: { mtimeMs: number; size: number } | null = null;
    try {
      wal = await stat(`${dbPath}-wal`);
    } catch {}
    return foldWalIntoFingerprint({ mtimeMs: main.mtimeMs, size: main.size }, wal);
  } catch {
    return null;
  }
}

function rememberRolloutParseCache(key: string, entry: RolloutCacheEntry): void {
  rolloutParseCache.delete(key);
  rolloutParseCache.set(key, entry);
  if (rolloutParseCache.size > ROLLOUT_PARSE_CACHE_LIMIT) {
    rolloutParseCache.delete(rolloutParseCache.keys().next().value!);
  }
}

export async function resolveLatestSqliteFile(dir: string, prefix: string): Promise<string | null> {
  try {
    const entries = await readdir(dir);
    let bestFile: string | null = null;
    let bestVersion = -1;
    for (const name of entries) {
      if (!name.startsWith(prefix) || !name.endsWith(".sqlite")) continue;
      const versionPart = name.slice(prefix.length, -".sqlite".length);
      const version = Number.parseInt(versionPart, 10);
      if (Number.isFinite(version) && version > bestVersion) {
        bestVersion = version;
        bestFile = join(dir, name);
      }
    }
    return bestFile;
  } catch {
    return null;
  }
}

interface SqliteRowsResult {
  rows: Array<Record<string, unknown>>;
  fingerprint: DbFingerprint | null;
}
interface SqliteReaderPending {
  resolve: (result: SqliteRowsResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

// 同一只读连接上探测可选列并查询，worker 和降级路径共用此选择，避免旧库空结果。
function selectCompatibleSql(
  db: DatabaseSync,
  sql: string,
  withoutColumn: SqlQueryPlan["withoutColumn"],
): string {
  if (
    withoutColumn &&
    !db
      .prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?")
      .get(withoutColumn.table, withoutColumn.column)
  ) {
    return withoutColumn.sql;
  }
  return sql;
}

// bridge 打包为单文件 CJS，worker 以内联源码 + { eval: true } 启动，将同步 DatabaseSync 移出主线程。
const SQLITE_READER_WORKER_SOURCE = `
(async () => {
  const [wt, fs, sqlite] = await Promise.all([import("node:worker_threads"), import("node:fs"), import("node:sqlite")]);
  const port = wt.parentPort;
  if (!port) return;
  const selectCompatibleSql = ${selectCompatibleSql.toString()};
  const fingerprintOf = (dbPath) => {
    try {
      const main = fs.statSync(dbPath);
      try {
        const wal = fs.statSync(dbPath + "-wal");
        if (wal.size > 0) return { mtimeMs: Math.max(main.mtimeMs, wal.mtimeMs), size: main.size + wal.size };
      } catch {}
      return { mtimeMs: main.mtimeMs, size: main.size };
    } catch { return null; }
  };
  port.on("message", (msg) => {
    try {
      const fingerprint = fingerprintOf(msg.dbPath);
      const db = new sqlite.DatabaseSync(msg.dbPath, { open: true, readOnly: true });
      let rows;
      try { rows = db.prepare(selectCompatibleSql(db, msg.sql, msg.withoutColumn)).all(...msg.params); }
      finally { db.close(); }
      // Windows 上先发结果会让调用方在连接关闭前删除/重建 SQLite，触发 EBUSY/EPERM。
      // 完成消息必须晚于 close；仅关闭本次连接，保留 worker 复用与已有缓存。
      port.postMessage({ id: msg.id, rows, fingerprint });
    } catch (queryFailed) {
      port.postMessage({ id: msg.id, error: String((queryFailed && queryFailed.message) || queryFailed) });
    }
  });
})().catch(async (startupFailed) => {
  try {
    const wt = await import("node:worker_threads");
    if (wt.parentPort) wt.parentPort.postMessage({ fatal: String((startupFailed && startupFailed.message) || startupFailed) });
  } catch {}
});
`;

let sqliteReaderWorker: Worker | null = null;
let sqliteReaderDisabled = false;
let sqliteReaderSeq = 0;
const sqliteReaderPending = new Map<number, SqliteReaderPending>();

function failSqliteReaderPending(error: Error): void {
  const pending = [...sqliteReaderPending.values()];
  sqliteReaderPending.clear();
  for (const entry of pending) {
    clearTimeout(entry.timer);
    entry.reject(error);
  }
}

function dropSqliteReaderWorker(worker: Worker): void {
  if (sqliteReaderWorker === worker) sqliteReaderWorker = null;
  void worker.terminate();
}

function ensureSqliteReaderWorker(): Worker | null {
  if (sqliteReaderDisabled) return null;
  if (sqliteReaderWorker) return sqliteReaderWorker;
  let worker: Worker;
  try {
    worker = new Worker(SQLITE_READER_WORKER_SOURCE, {
      eval: true,
      name: "codex-usage-sqlite-reader",
    });
  } catch {
    // 环境不允许 worker_threads（受限沙箱等）：长期走主线程同步 fallback，功能不受影响
    sqliteReaderDisabled = true;
    return null;
  }
  // 空闲（无 in-flight 查询）时 unref，避免常驻 worker 线程阻止进程退出；
  // 有查询在飞时再 ref，保证短生命周期进程不会在读完之前退出。
  worker.unref();
  worker.on("message", (message: unknown) => {
    const payload = asRecord(message);
    if (typeof payload.fatal === "string") {
      // 脚本级失败（例如内置模块缺失）重试无意义，直接长期回退主线程
      sqliteReaderDisabled = true;
      failSqliteReaderPending(new Error(payload.fatal));
      dropSqliteReaderWorker(worker);
      return;
    }
    const id = typeof payload.id === "number" ? payload.id : -1;
    const pending = sqliteReaderPending.get(id);
    if (!pending) return;
    sqliteReaderPending.delete(id);
    clearTimeout(pending.timer);
    if (sqliteReaderPending.size === 0) worker.unref();
    if (typeof payload.error === "string") {
      pending.reject(new Error(payload.error));
      return;
    }
    const fingerprint = asRecord(payload.fingerprint);
    pending.resolve({
      rows: Array.isArray(payload.rows) ? (payload.rows as Array<Record<string, unknown>>) : [],
      fingerprint:
        typeof fingerprint.mtimeMs === "number" && typeof fingerprint.size === "number"
          ? { mtimeMs: fingerprint.mtimeMs, size: fingerprint.size }
          : null,
    });
  });
  worker.on("error", () => {
    sqliteReaderDisabled = true;
    failSqliteReaderPending(new Error("codex usage sqlite reader worker failed"));
    dropSqliteReaderWorker(worker);
  });
  worker.on("exit", () => {
    failSqliteReaderPending(new Error("codex usage sqlite reader worker exited"));
    if (sqliteReaderWorker === worker) sqliteReaderWorker = null;
  });
  sqliteReaderWorker = worker;
  return worker;
}

function querySqliteInWorker(
  dbPath: string,
  sql: string,
  params: Array<string | number>,
  withoutColumn?: SqlQueryPlan["withoutColumn"],
): Promise<SqliteRowsResult> {
  return new Promise<SqliteRowsResult>((_resolve, reject) => {
    const worker = ensureSqliteReaderWorker();
    if (!worker) {
      reject(new Error("codex usage sqlite reader worker unavailable"));
      return;
    }
    const id = ++sqliteReaderSeq;
    const timer = setTimeout(() => {
      failSqliteReaderPending(new Error("codex usage sqlite worker query timeout"));
      dropSqliteReaderWorker(worker);
    }, SQLITE_READER_QUERY_TIMEOUT_MS);
    timer.unref();
    sqliteReaderPending.set(id, { resolve: _resolve, reject, timer });
    worker.ref();
    worker.postMessage({ id, dbPath, sql, params, withoutColumn });
  });
}

function querySqliteOnMainThread(
  dbPath: string,
  sql: string,
  params: Array<string | number>,
  withoutColumn?: SqlQueryPlan["withoutColumn"],
): SqliteRowsResult {
  const fingerprint = dbFileFingerprint(dbPath);
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try {
    return {
      rows: db.prepare(selectCompatibleSql(db, sql, withoutColumn)).all(...params),
      fingerprint,
    };
  } finally {
    db.close();
  }
}

export async function querySqliteRows(
  dbPath: string,
  sql: string,
  params: Array<string | number>,
  withoutColumn?: SqlQueryPlan["withoutColumn"],
): Promise<SqliteRowsResult> {
  try {
    const result = await querySqliteInWorker(dbPath, sql, params, withoutColumn);
    usageStoreCounters.sqliteWorkerQueries += 1;
    return result;
  } catch {
    // 降级路径：worker 不可用 / 超时 / 查询失败时仍要返回正确数据，
    // 代价是这一次读取会阻塞 bridge 事件循环。
    usageStoreCounters.sqliteMainThreadQueries += 1;
    return querySqliteOnMainThread(dbPath, sql, params, withoutColumn);
  }
}

function isSameFingerprint(
  cache: { path: string; mtimeMs: number; size: number } | null,
  path: string,
  fingerprint: DbFingerprint | null,
): boolean {
  return Boolean(
    fingerprint &&
    cache &&
    cache.path === path &&
    cache.mtimeMs === fingerprint.mtimeMs &&
    cache.size === fingerprint.size,
  );
}

/** 读取 `state_*.sqlite` 的 `threads`：全表缓存命中内存过滤 → 时间窗 SQL WHERE 下推 → 全表读取并缓存 */
export async function readThreadsFromStateDb(
  stateDbPath: string,
  options: ThreadRowsReadOptions = {},
): Promise<DbRowsReadResult<ThreadRow>> {
  const sinceMs = nonNegInt(options.sinceMs);
  const fingerprint =
    options.fingerprint === undefined ? await readDbFingerprint(stateDbPath) : options.fingerprint;
  if (isSameFingerprint(stateDbCache, stateDbPath, fingerprint)) {
    usageStoreCounters.stateDbFullCacheHits += 1;
    return {
      rows: filterCachedThreadRows(stateDbCache!.rows, sinceMs, options.activeThreadIds),
      fingerprint,
    };
  }
  try {
    const plan = buildThreadRowsQuery(sinceMs, options.activeThreadIds);
    const raw = await querySqliteRows(stateDbPath, plan.sql, plan.params, plan.withoutColumn);
    const rows = raw.rows.map(mapThreadRow);
    const effective = raw.fingerprint ?? fingerprint;
    // 只有全表读取才能写全表缓存：过滤后的行集不是全表事实，否则后续 all 查询会漏数据
    if (sinceMs <= 0 && effective) {
      stateDbCache = { path: stateDbPath, mtimeMs: effective.mtimeMs, size: effective.size, rows };
    }
    return { rows, fingerprint: effective };
  } catch {
    return { rows: [], fingerprint };
  }
}

/** 读取 `thread_history_*.sqlite` 的 `thread_turns`；缓存与下推规则同 `readThreadsFromStateDb` */
export async function readTurnsFromHistoryDb(
  historyDbPath: string,
  options: TurnRowsReadOptions = {},
): Promise<DbRowsReadResult<TurnRecord>> {
  const sinceMs = nonNegInt(options.sinceMs);
  const untilMs = nonNegInt(options.untilMs);
  const fingerprint =
    options.fingerprint === undefined
      ? await readDbFingerprint(historyDbPath)
      : options.fingerprint;
  if (isSameFingerprint(historyDbCache, historyDbPath, fingerprint)) {
    usageStoreCounters.historyDbFullCacheHits += 1;
    return { rows: filterCachedTurnRows(historyDbCache!.rows, sinceMs, untilMs), fingerprint };
  }
  try {
    const plan = buildTurnRowsQuery(sinceMs, untilMs);
    const raw = await querySqliteRows(historyDbPath, plan.sql, plan.params);
    const rows = raw.rows.map(mapTurnRow);
    const effective = raw.fingerprint ?? fingerprint;
    if (sinceMs <= 0 && effective) {
      historyDbCache = {
        path: historyDbPath,
        mtimeMs: effective.mtimeMs,
        size: effective.size,
        rows,
      };
    }
    return { rows, fingerprint: effective };
  } catch {
    return { rows: [], fingerprint };
  }
}

function readNativeTokenUsage(value: unknown) {
  const usage = asRecord(value);
  return {
    total: nonNegInt(usage.total_tokens),
    input: nonNegInt(usage.input_tokens),
    output: nonNegInt(usage.output_tokens),
    reasoning: nonNegInt(usage.reasoning_output_tokens),
    cacheCreation: nonNegInt(usage.cache_write_input_tokens),
    cacheRead: nonNegInt(usage.cached_input_tokens),
  };
}

function emptyRolloutUsage(forked: boolean): ParsedRolloutUsage {
  return { forked, samples: [], turnTimestampsMs: [] };
}

export async function parseRolloutUsage(
  thread: ThreadRow,
  fallbackTimestampMs: number,
): Promise<ParsedRolloutUsage> {
  const { id, rolloutPath, threadSource } = thread;
  const knownFork = threadSource === SELECTION_SIDE_CHAT_THREAD_SOURCE;
  if (!rolloutPath) return emptyRolloutUsage(knownFork);
  // 用量归属依赖属主与来源；不能把同一路径另一条线程行的解析结果当作本线程事实。
  const key = JSON.stringify([rolloutPath, id, threadSource]);
  const inFlight = rolloutParseInFlight.get(key);
  if (inFlight) return inFlight;
  const pending = parseRolloutUsageUncoalesced(thread, fallbackTimestampMs, key, knownFork).finally(
    () => {
      if (rolloutParseInFlight.get(key) === pending) {
        rolloutParseInFlight.delete(key);
      }
    },
  );
  rolloutParseInFlight.set(key, pending);
  return pending;
}

async function parseRolloutUsageUncoalesced(
  thread: ThreadRow,
  fallbackTimestampMs: number,
  key: string,
  knownFork: boolean,
): Promise<ParsedRolloutUsage> {
  const { id, rolloutPath, model: fallbackModel } = thread;
  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(rolloutPath);
    if (!fileStat.isFile()) return emptyRolloutUsage(knownFork);
  } catch {
    return emptyRolloutUsage(knownFork);
  }
  const cached = rolloutParseCache.get(key);
  if (cached && cached.mtimeMs === fileStat.mtimeMs && cached.size === fileStat.size) {
    usageStoreCounters.rolloutCacheHits += 1;
    rememberRolloutParseCache(key, cached);
    return cached.usage;
  }

  const samples: UsageEventSample[] = [];
  const turnTimestampsMs: number[] = [];
  let forked = knownFork;
  let matchedSessionMeta = false;
  let ownUsageBoundary = false;
  const responseIds = new Set<string>();
  let currentModel = fallbackModel;
  let prevTotal: ReturnType<typeof readNativeTokenUsage> | null = null;
  const pushSample = (
    timestampMs: number,
    delta: ReturnType<typeof readNativeTokenUsage>,
  ): void => {
    if (delta.total <= 0) return;
    samples.push({
      timestampMs,
      modelId: currentModel ?? fallbackModel,
      totalTokens: delta.total,
      inputTokens: delta.input,
      outputTokens: delta.output,
      reasoningTokens: delta.reasoning,
      cacheCreationTokens: delta.cacheCreation,
      cacheReadTokens: delta.cacheRead,
      requestCount: 1,
    });
  };

  const consumeLine = (line: string): void => {
    if (
      !line.includes('"token_count"') &&
      !line.includes('"turn_context"') &&
      (matchedSessionMeta || !line.includes('"session_meta"')) &&
      !(
        forked &&
        (line.includes('"token_usage_record"') || line.includes('"thread_settings_applied"'))
      )
    ) {
      return;
    }
    try {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const payload = asRecord(parsed.payload);
      if (parsed.type === "session_meta") {
        if (matchedSessionMeta || payload.id !== id) return;
        matchedSessionMeta = true;
        const parent = payload.forked_from_id;
        const hasForkParent = typeof parent === "string" && parent.length > 0 && parent !== id;
        forked ||= hasForkParent || payload.thread_source === SELECTION_SIDE_CHAT_THREAD_SOURCE;
        // Referenced 文件的父前缀并未复制进来。revert 的同线程 history_base 不是 fork 父边界。
        ownUsageBoundary = hasForkParent && asRecord(payload.history_base).thread_id === parent;
        return;
      }
      const parsedTs =
        typeof parsed.timestamp === "string" ? Date.parse(parsed.timestamp) : Number.NaN;
      const timestampMs =
        Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : fallbackTimestampMs;
      if (parsed.type === "turn_context") {
        const collabSettings = asRecord(asRecord(payload.collaboration_mode).settings);
        const turnModel = normalizeModelId(payload.model) ?? normalizeModelId(collabSettings.model);
        if (turnModel) currentModel = turnModel;
        turnTimestampsMs.push(timestampMs);
        return;
      }
      if (parsed.type === "token_usage_record" && forked) {
        // Copied fork 会重写前缀的文件时间戳，但记录的 thread_id 仍然属于原请求线程。
        const responseId = payload.response_id;
        const usage = asRecord(payload.usage);
        if (
          payload.thread_id === id &&
          typeof responseId === "string" &&
          responseId.length > 0 &&
          typeof usage.total_tokens === "number" &&
          Number.isSafeInteger(usage.total_tokens) &&
          usage.total_tokens >= 0 &&
          !responseIds.has(responseId)
        ) {
          responseIds.add(responseId);
          pushSample(timestampMs, readNativeTokenUsage(usage));
        }
        return;
      }
      if (parsed.type === "event_msg") {
        if (forked && payload.type === "thread_settings_applied" && payload.thread_id === id) {
          // Copied fork 在复制父前缀之后才写入子线程自己的配置检查点。
          ownUsageBoundary = true;
          return;
        }
        if (payload.type !== "token_count") return;
        // 原生先落逐响应记录，后写累计计数；两者不能对同一请求重复入账。
        if (forked && responseIds.size > 0) return;
        const info = asRecord(payload.info);
        const total = readNativeTokenUsage(info.total_token_usage);
        if (forked && (!ownUsageBoundary || !prevTotal)) {
          // 首条累计及 last 都可能来自父线程恢复态；未证明归属时只设基线。
          if (total.total > 0) prevTotal = total;
          return;
        }
        if (total.total === 0) {
          if (!forked) pushSample(timestampMs, readNativeTokenUsage(info.last_token_usage));
        } else if (!prevTotal) {
          const last = readNativeTokenUsage(info.last_token_usage);
          prevTotal = total;
          pushSample(timestampMs, last.total > 0 && last.total <= total.total ? last : total);
        } else if (total.total > prevTotal.total) {
          pushSample(timestampMs, {
            total: total.total - prevTotal.total,
            input: Math.max(0, total.input - prevTotal.input),
            output: Math.max(0, total.output - prevTotal.output),
            reasoning: Math.max(0, total.reasoning - prevTotal.reasoning),
            cacheCreation: Math.max(0, total.cacheCreation - prevTotal.cacheCreation),
            cacheRead: Math.max(0, total.cacheRead - prevTotal.cacheRead),
          });
          prevTotal = total;
        }
      }
    } catch {
      // 忽略截断或非 JSON 行
    }
  };

  // 时间片让出：rollout 行解析是纯同步 CPU 工作，整读路径（≤4MB）一次性解析会把事件循环整段占住。
  // 每超过 EVENT_LOOP_YIELD_SLICE_MS 就让出一个宏任务，使 usage 查询期间的 event-loop lag 有明确上限。
  let sliceStartedAt = Date.now();
  const maybeYieldToEventLoop = async (): Promise<void> => {
    if (Date.now() - sliceStartedAt <= EVENT_LOOP_YIELD_SLICE_MS) return;
    await yieldToEventLoop();
    sliceStartedAt = Date.now();
  };

  const consumeChunkText = async (chunk: string): Promise<void> => {
    let pos = 0;
    let lineCount = 0;
    while (pos < chunk.length) {
      let next = chunk.indexOf("\n", pos);
      if (next === -1) next = chunk.length;
      consumeLine(chunk.slice(pos, next));
      pos = next + 1;
      // 每 64 行才查一次时钟，避免逐行取时间的开销盖过解析本身
      lineCount += 1;
      if (lineCount % 64 === 0) await maybeYieldToEventLoop();
    }
  };

  if (fileStat.size <= ROLLOUT_STREAM_THRESHOLD_BYTES) {
    let content: string;
    try {
      content = await readFile(rolloutPath, "utf8");
    } catch {
      return emptyRolloutUsage(forked);
    }
    await consumeChunkText(content);
  } else {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(rolloutPath, "r");
    } catch {
      return emptyRolloutUsage(forked);
    }
    try {
      const buffer = Buffer.allocUnsafe(ROLLOUT_STREAM_CHUNK_BYTES);
      const decoder = new StringDecoder("utf8");
      let remainder = "";
      let offset = 0;
      while (offset < fileStat.size) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        if (bytesRead <= 0) break;
        offset += bytesRead;
        const text = remainder + decoder.write(buffer.subarray(0, bytesRead));
        const lastNewline = text.lastIndexOf("\n");
        if (lastNewline === -1) {
          remainder = text;
          continue;
        }
        await consumeChunkText(text.slice(0, lastNewline));
        remainder = text.slice(lastNewline + 1);
      }
      const tail = remainder + decoder.end();
      if (tail) await consumeChunkText(tail);
    } catch {
      return emptyRolloutUsage(forked);
    } finally {
      await handle.close();
    }
  }

  usageStoreCounters.rolloutParses += 1;
  const usage = { forked, samples, turnTimestampsMs };
  rememberRolloutParseCache(key, {
    mtimeMs: fileStat.mtimeMs,
    size: fileStat.size,
    usage,
  });
  return usage;
}
