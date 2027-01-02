import { useEffect, useState } from "react";
import { AppState, Keyboard, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import type { RunnerWebSocketManager } from "../../runnerWs/RunnerWebSocketManager";
import { useAppStyles } from "../styles";

type Consent = { requestId: string; runId: string; subscriptionId: string; question: string; generation: number };
type Action = { kind?: string; requestId?: string; desktopSubscriptionId?: string;
  input?: { params?: { questions?: { id?: string; question?: string }[] } } };

// This question belongs to the original turn subscription. Never route it through
// tool approvals, which can be remembered or resolved without a tap.
export function useDesktopConsent(manager: RunnerWebSocketManager) {
  const [pending, setPending] = useState<Consent[]>([]);
  const current = pending[0];
  useEffect(() => {
    const off = manager.subscribe({ channel: "agent" }, (message) => {
      const runId = message.streamId;
      if (!runId) return;
      const event = message.payload as { type?: string; payload?: Action; activeActions?: Action[] };
      if (message.op === "event" && ["action.resolved", "turn.completed", "turn.interrupted", "turn.failed"].includes(event?.type || "")) {
        setPending((list) => !list.length ? list : list.filter((entry) => entry.runId !== runId
          || event.type === "action.resolved" && entry.requestId !== event.payload?.requestId));
        return;
      }
      const actions = message.op === "turn.accepted" ? event?.activeActions
        : message.op === "event" && event?.type === "action.requested" ? [event.payload] : null;
      if (!Array.isArray(actions)) return;
      for (const action of actions) {
        const subscriptionId = action?.desktopSubscriptionId, requestId = action?.requestId;
        const field = action?.input?.params?.questions?.[0];
        const question = field?.question;
        if (!subscriptionId || !requestId || action.kind !== "user_input" || field?.id !== "desktop" || typeof question !== "string") continue;
        const { connected, generation } = manager.getSnapshot();
        if (!connected) return;
        setPending((list) => list.some((entry) => entry.requestId === requestId) ? list
          : [...list, { requestId, runId, subscriptionId, question, generation }]);
      }
    });
    const disconnect = manager.subscribeSnapshot(() => {
      if (!manager.getSnapshot().connected) setPending((list) => list.length ? [] : list);
    });
    return () => { off(); disconnect(); };
  }, [manager]);
  if (!current) return null;
  const respond = (answer: string) => {
    const { connected, generation } = manager.getSnapshot();
    if (!connected || generation !== current.generation || AppState.currentState !== "active") return;
    const { subscriptionId, runId, requestId } = current;
    setPending((list) => list.filter((entry) => entry !== current));
    void manager.request({ channel: "agent", op: "action.respond", operationId: subscriptionId, streamId: runId,
      payload: { requestId, decision: "result", result: { answers: { desktop: { answers: [answer] } } } } }).catch(() => {});
  };
  return { requestId: current.requestId, question: current.question, respond };
}

export function DesktopConsent({ question, respond }: NonNullable<ReturnType<typeof useDesktopConsent>>) {
  const styles = useAppStyles();
  useEffect(() => { Keyboard.dismiss(); }, []);
  // Keep this above the chat popup without presenting a second native modal before the PIN form.
  return <View style={[styles.approvalBackdrop, StyleSheet.absoluteFill, { zIndex: 301, elevation: 301 }]} accessibilityViewIsModal>
    <View style={[styles.approvalModalCard, { maxHeight: "100%" }]}>
      <ScrollView contentContainerStyle={styles.approvalAlertBody}>
        <Text style={styles.approvalMessageText}>{question}</Text>
      </ScrollView>
      <View style={styles.approvalActionList}>
        {["見送る", "今回だけ許可"].map((answer) => (
          <TouchableOpacity accessibilityRole="button" key={answer} style={styles.approvalAlertButton} onPress={() => respond(answer)}>
            <Text style={styles.approvalAlertButtonText}>{answer}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  </View>;
}
