import { randomUUID } from "node:crypto";

const allow = "今回だけ許可";

// One request belongs to one live chat connection. Its decision never enters a
// provider's approval policy, history parser or session-wide permission store.
export function createDesktopDevelopment({ origin, threadId, reason, caller, emit, interrupt, prepare }) {
  const requestId = randomUUID();
  const question = {
    requestId, kind: "user_input", decisions: ["result"], title: "Macの一時解除",
    startedAtMs: Date.now(),
    input: { method: "item/tool/requestUserInput", params: { threadId, questions: [{
      id: "desktop", header: "Macの一時解除", isOther: false, isSecret: false,
      question: `Macの一時解除を許可しますか？\nMacの自動解除が使える場合のみ、通常のセッション全体が最大60秒開き、現地で画面が見えます。終了・中断時に再ロックします。\n作業　${reason}`,
      options: [{ label: "見送る", description: "ロックを維持します" }, { label: allow, description: "Macの標準認証で解除を試します" }],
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
    accepts(consumer) { return consumer?.ws === ws && origin.valid() && !origin.signal.aborted; },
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
      deadline = setTimeout(interrupted, 60_000);
      opening = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return prepare({ kind: "desktop", label: "開発作業" }, {
          development: true, signal: controller.signal, onInvalidated: interrupted,
        });
      });
      try { await opening; } catch { return end(); }
      if (!origin.valid() || caller.aborted) interrupted();
      return stopping || { status: "active" };
    },
    end,
  };
}
