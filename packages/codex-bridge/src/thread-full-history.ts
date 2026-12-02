import type { CodexRpcPort } from "./contract.js";
import type { ThreadProjectionState } from "./thread-state-types.js";
import { array, object, string } from "./json.js";
import { mergeNativeTurn } from "./merge-turn.js";
import { hydrateNativeTurnItems } from "./native-paging.js";
import { findTurnEntry, noteTurnReplaced } from "./thread-index.js";

/**
 * ThreadStateStore 的显式历史读取构件，缓存只合并在途只读 IO，不保存会话或 accepted queue。
 * 拆出是为保持 store 的 800 行边界；state、epoch/deletion 校验和发布仍由 store 授权。
 */
export class ThreadFullHistoryReader {
  private readonly reads = new WeakMap<
    ThreadProjectionState,
    Map<string, { epoch: string; promise: Promise<void> }>
  >();

  async read(input: {
    rpc: CodexRpcPort;
    threadId: string;
    state: ThreadProjectionState;
    assertCurrent: () => void;
    onChange: () => void;
  }): Promise<void> {
    const { rpc, threadId, state, assertCurrent, onChange } = input;
    const epoch = state.epoch;
    assertCurrent();
    for (const value of array(state.thread.turns)) {
      const turn = object(value);
      if (turn.itemsView !== "notLoaded" && turn.itemsView !== "summary") continue;
      const turnId = string(turn.id);
      let reads = this.reads.get(state);
      if (!reads) {
        reads = new Map();
        this.reads.set(state, reads);
      }
      const current = reads.get(turnId);
      let pending = current?.epoch === epoch ? current.promise : undefined;
      if (!pending) {
        const ownerReads = reads;
        // 先登记 in-flight 再启动 IO，同轮并发只读只有一条补全写入路径。
        pending = Promise.resolve()
          .then(async () => {
            const items = await hydrateNativeTurnItems(rpc, threadId, turnId);
            // 根因：补读期间可发生删除、重载或终态通知，旧响应不能复活旧 epoch 或覆盖终态。
            assertCurrent();
            const latest = findTurnEntry(state.thread, turnId);
            if (!latest) throw new Error("Conversation history changed while reading");
            const merged = mergeNativeTurn({ ...turn, itemsView: "full", items }, latest.turn);
            array(state.thread.turns)[latest.index] = merged;
            noteTurnReplaced(state.thread, latest.index, merged);
            onChange();
          })
          .finally(() => {
            if (ownerReads.get(turnId)?.promise === pending) ownerReads.delete(turnId);
            if (!ownerReads.size && this.reads.get(state) === ownerReads) this.reads.delete(state);
          });
        reads.set(turnId, { epoch, promise: pending });
      }
      await pending;
      assertCurrent();
    }
  }
}
