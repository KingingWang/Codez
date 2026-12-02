// 仅由 E2E Host 启动器（openFaultInjectedHostWindow）预加载；生产入口不引用此文件。
// 只在真实 Host<->CLI stdio 边界观察/延迟/失败 createSelectionSideSession 命令帧：
// 不替换命令 ledger、Host 路由、Renderer pending registry 或 CLI 执行对象，
// 因此「即时反馈、重复点击合并、失败收口、迟到归属」全部由产品代码产生。
const fs = require("node:fs");
const { join } = require("node:path");
const { StringDecoder } = require("node:string_decoder");
const { syncBuiltinESMExports } = require("node:module");
const childProcess = require("node:child_process");

const root = process.env.CODEZ_E2E_HOST_FAULT_ROOT;
const controlPath = join(root, "side-chat-creation-control.json");
const logPath = join(root, `host-boundary-${process.pid}.jsonl`);
const COMMAND_TYPE = "createSelectionSideSession";

const readControl = () => {
  try {
    return JSON.parse(fs.readFileSync(controlPath, "utf8"));
  } catch {
    return {};
  }
};
const log = (event) =>
  fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, at: Date.now(), ...event }) + "\n");

const spawn = childProcess.spawn;
childProcess.spawn = function (...args) {
  const child = spawn.apply(this, args);
  if (!child.stdin || !child.stdout) return child;
  const rawWrite = child.stdin.write.bind(child.stdin);
  /** frameId -> commandId：响应帧没有 commandId，需要按请求帧 id 关联。 */
  const tracked = new Map();
  /** 被 hold 的请求帧；release 后原样写入真实 CLI，fork 仍只发生一次。 */
  const held = [];
  /** 由本边界注入的错误响应帧 id；不能再记成 CLI 的真实 ACK。 */
  const injected = new Set();
  let requestBuffer = "";
  let responseBuffer = "";
  let watcher = null;

  const flushHeld = () => {
    const released = new Set(readControl().released ?? []);
    for (let index = held.length - 1; index >= 0; index -= 1) {
      const item = held[index];
      if (!released.has(item.commandId)) continue;
      held.splice(index, 1);
      log({ kind: "create-command-released", id: item.commandId });
      rawWrite(`${item.line}\n`);
    }
  };

  child.stdin.write = function (chunk, ...rest) {
    const callback = rest.find((item) => typeof item === "function");
    requestBuffer += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    const lines = requestBuffer.split("\n");
    requestBuffer = lines.pop() ?? "";
    const passthrough = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        passthrough.push(line);
        continue;
      }
      if (frame?.method !== "v4/command" || frame?.params?.type !== COMMAND_TYPE) {
        passthrough.push(line);
        continue;
      }
      const commandId = String(frame.params?.commandId ?? `frame-${frame.id}`);
      tracked.set(frame.id, commandId);
      log({
        kind: "create-command",
        id: commandId,
        frameId: frame.id,
        parentId: frame.params?.sessionId ?? null,
        hasFirstInput: Boolean(frame.params?.payload?.firstInput),
        workspaceIdentity: frame.params?.payload?.workspaceIdentity ?? null,
        remoteSessionId: frame.params?.payload?.remoteSessionId ?? null,
      });
      const control = readControl();
      const mode = control.mode ?? "pass";
      if (mode === "fail") {
        // 真实边界故障：命令不下发 CLI（不产生半注册 child），按 JSON-RPC error 回应，
        // 走 Host/Renderer 既有失败路径（ACK 错误必须可见，不自动重 fork）。
        log({ kind: "create-command-failed", id: commandId });
        injected.add(frame.id);
        const errorFrame = JSON.stringify({
          id: frame.id,
          error: {
            code: -32000,
            message: control.failMessage ?? "E2E_SSC_CREATE_FAULT_MESSAGE",
          },
        });
        setImmediate(() => child.stdout.emit("data", Buffer.from(`${errorFrame}\n`)));
        continue;
      }
      if (mode === "hold" && !(control.released ?? []).includes(commandId)) {
        held.push({ commandId, line });
        log({ kind: "create-command-held", id: commandId });
        // 控制文件由测试侧原子 rename 写入；目录 watch 触发后按 released 列表放行。
        watcher ??= fs.watch(root, () => flushHeld());
        continue;
      }
      passthrough.push(line);
    }
    if (!passthrough.length) {
      if (callback) setImmediate(callback, null);
      return true;
    }
    const payload = passthrough.map((line) => `${line}\n`).join("");
    return callback ? rawWrite(payload, callback) : rawWrite(payload);
  };

  const emit = child.stdout.emit;
  const decoder = new StringDecoder("utf8");
  child.stdout.emit = function (event, chunk, ...rest) {
    if (event !== "data") return emit.call(this, event, chunk, ...rest);
    responseBuffer += decoder.write(chunk);
    const lines = responseBuffer.split("\n");
    responseBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let frame;
      try {
        frame = JSON.parse(line);
      } catch {
        emit.call(this, "data", Buffer.from(`${line}\n`));
        continue;
      }
      const commandId = tracked.get(frame?.id);
      if (commandId !== undefined) {
        if (injected.has(frame.id)) {
          // 注入的错误响应不是 CLI 的真实 ACK；单独记一类事件，
          // 这样 create-result 计数仍然只反映「CLI 真的回答过」。
          injected.delete(frame.id);
          log({
            kind: "create-fault-injected",
            id: commandId,
            frameId: frame.id,
            error: frame?.error?.message ?? null,
          });
          emit.call(this, "data", Buffer.from(`${line}\n`));
          continue;
        }
        // v4/command 的 JSON-RPC result 就是 ACK：{ status, message?, result?: { sessionId } }。
        log({
          kind: "create-result",
          id: commandId,
          frameId: frame.id,
          status: frame?.result?.status ?? null,
          childSessionId: frame?.result?.result?.sessionId ?? null,
          error: frame?.error?.message ?? null,
        });
      }
      emit.call(this, "data", Buffer.from(`${line}\n`));
    }
    return true;
  };

  child.on("exit", () => {
    try {
      watcher?.close();
    } catch {
      // watcher 关闭失败不影响 Host 退出路径。
    }
  });
  return child;
};

syncBuiltinESMExports();
log({ kind: "ready" });
// UtilityProcess 不执行 Node --require 参数：测试启动器加载边界后进入原 Host 模块。
void import(require("node:url").pathToFileURL(process.argv[2]).href);
