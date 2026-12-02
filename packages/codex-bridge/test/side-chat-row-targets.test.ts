import assert from "node:assert/strict";
import test from "node:test";
import { projectThread } from "../src/projection.js";
import { SELECTION_SIDE_CHAT_THREAD_SOURCE } from "../src/selection-side-chat.js";
import { setup, cwd, sessionId } from "./fixtures/commands-fixture.js";

for (const type of ["forkAssistant", "editUserQuery", "retryTurn", "continue"] as const) {
  test(`side-chat ${type} resolves only visible own rows without inherited items`, async (t) => {
    const h = await setup(t);
    const ownTurns = structuredClone(h.authority.thread.turns);
    if (type === "continue") {
      ownTurns[0]!.status = "interrupted";
      ownTurns[0]!.items.push({
        type: "commandExecution",
        id: "own-completed-tool",
        command: "synthetic",
        cwd,
        status: "completed",
        aggregatedOutput: "",
      });
    }
    const state = h.store.markStarted({
      ...h.authority.thread,
      threadSource: SELECTION_SIDE_CHAT_THREAD_SOURCE,
      forkedFromId: "parent-thread",
      turns: [
        { id: "inherited-turn", status: "completed", itemsView: "notLoaded", items: [] },
        ...ownTurns,
      ],
    });
    state.sideChat = {
      parentThreadId: "parent-thread",
      inheritedTurnIds: new Set(["inherited-turn"]),
    };
    const snapshot = projectThread(state.thread, {
      workspacePath: cwd,
      hiddenTurnIds: state.sideChat.inheritedTurnIds,
    });
    const row = snapshot.rows.window.find((candidate) => candidate.kind === "userInput")!;
    const target = { rowId: row.rowId, entityId: row.entityId! };
    // 本用例只锁定命令目标解析；冷恢复、历史替换与继承正文补全由 store/native 回归独立验证。
    h.store.reloadAfterHistoryChange = async () => state;
    h.rpc.handlers.set("thread/revert", () => ({}));
    h.rpc.handlers.set("thread/fork", () => ({
      thread: { ...h.authority.thread, id: "forked-own-turn" },
    }));
    const command =
      type === "continue"
        ? {
            ...h.command("sendText", { text: "", interruptedContinueTarget: target }),
            baseRevision: state.revision,
            baseLogEpoch: state.epoch,
          }
        : h.command(
            type,
            type === "editUserQuery" ? { target, newText: "Edited own question" } : { target },
          );
    const ack = await h.execute(command);
    assert.equal(ack.status, "accepted", ack.message);
    assert.equal(
      h.rpc.calls.some(
        (call) => call.method === "thread/items/list" || call.method === "thread/turns/list",
      ),
      false,
    );
    if (type === "forkAssistant") {
      assert.deepEqual(h.rpc.params("thread/fork"), [
        { threadId: sessionId, lastTurnId: ownTurns[0]!.id },
      ]);
    } else if (type !== "continue") {
      assert.deepEqual(h.rpc.params("thread/revert"), [
        { threadId: sessionId, beforeTurnId: ownTurns[0]!.id },
      ]);
    }
  });
}
