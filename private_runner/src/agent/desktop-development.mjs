import { basename } from "node:path";
import { randomUUID } from "node:crypto";

const workMinutes = 30;
const allow = "今回だけ許可";

// One request belongs to one live chat connection. Its decision never enters a
// provider's approval policy, history parser or session-wide permission store.
export function createDesktopDevelopment({ origin, threadId, reason, caller, emit, interrupt, prepare }) {
  const requestId = randomUUID();
  const { desktopSubscriptionId } = origin;
  const source = desktopSubscriptionId ? `依頼元　${basename(origin.conversation.cwd)}（${threadId.slice(-8)}）\n` : "";
  const question = {
    ...(desktopSubscriptionId ? { desktopSubscriptionId } : {}),
    requestId, kind: "user_input", decisions: ["result"], title: "Macの一時解除",
    startedAtMs: Date.now(),
    input: { method: "item/tool/requestUserInput", params: { threadId, questions: [{
      id: "desktop", header: "Macの一時解除", isOther: false, isSecret: false,
      question: `Macの一時解除を許可しますか？\n許可後は90秒以内にiPhoneでカードのPINを入力して「承認して送信」を押してください。${desktopSubscriptionId ? "チャットを閉じても作業は続きます。Bittyを前面に保ってください。" : ""}解除後は最大${workMinutes}分、現地の全画面を黒いパネルで覆います。OSの画面や切り替え時、異常時は内容が見えることがあります。終了・中断時に再ロックを試みます。\n${source}作業　${reason}`,
      options: [{ label: "見送る", description: "ロックを維持します" }, { label: allow, description: "本人用のPIN入力画面を開きます" }],
    }] } },
  };
  const decision = Promise.withResolvers();
  const controller = new AbortController();
  const { ws } = origin;
  let pending = true, opening, stopping, deadline, heartbeat, ping;
  function resolve(approved) {
    if (!pending) return;
    pending = false;
    clearTimeout(deadline);
    decision.resolve(approved);
    emit("action.resolved", { requestId, outcome: approved ? "completed" : "cancelled" });
  }
  function end() {
    if (stopping) return stopping;
    stopping = (async () => {
      if (!opening) return { status: "cancelled" };
      try {
        const desktop = await opening;
        try { await desktop.close(); } catch { return { status: "relock_unconfirmed" }; }
        return { status: "relocked" };
      } catch (error) {
        return { status: error.stopUnconfirmed ? "relock_unconfirmed" : "unavailable" };
      }
    })();
    clearTimeout(deadline);
    clearInterval(heartbeat);
    ws.removeListener("pong", pong);
    origin.signal.removeEventListener("abort", interrupted);
    caller.removeEventListener("abort", interrupted);
    controller.abort();
    resolve(false);
    return stopping;
  }
  function interrupted() {
    if (stopping) return;
    void end();
    if (opening) interrupt();
  }
  function pong(data) {
    if (ping && data.toString() === ping) ping = null;
  }
  return {
    question,
    accepts({ actionConsumerId: consumer, actionScope }) {
      if (consumer?.ws !== ws || !origin.valid() || origin.signal.aborted) return false;
      return desktopSubscriptionId
        ? actionScope === "all" && consumer.subscriptionId === desktopSubscriptionId
        : actionScope === "user_input";
    },
    answer(result) {
      const approved = Date.now() < question.startedAtMs + 90_000
        && JSON.stringify(result) === JSON.stringify({ answers: { desktop: { answers: [allow] } } });
      resolve(approved);
    },
    async begin() {
      caller.addEventListener("abort", interrupted, { once: true });
      origin.signal.addEventListener("abort", interrupted, { once: true });
      deadline = setTimeout(end, 90_000);
      emit("action.requested", question);
      if (!await decision.promise || stopping || !origin.valid() || caller.aborted) return end();
      // A TCP connection can go silent without delivering a close event.
      ws.on("pong", pong);
      heartbeat = setInterval(() => {
        if (ping || !origin.valid()) return interrupted();
        ping = randomUUID();
        try { ws.ping(ping); } catch { interrupted(); }
      }, 2000);
      const unlockBy = Date.now() + 90_000;
      deadline = setTimeout(end, 90_000);
      opening = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return prepare({ origin, signal: controller.signal, onInvalidated: interrupted });
      });
      try { await opening; } catch { return end(); }
      if (!origin.valid() || caller.aborted) interrupted();
      if (stopping || Date.now() >= unlockBy) return end();
      clearTimeout(deadline);
      origin.retainWhileUnlocked(controller.signal);
      deadline = setTimeout(interrupted, workMinutes * 60_000);
      return { status: "active" };
    },
    end,
  };
}
