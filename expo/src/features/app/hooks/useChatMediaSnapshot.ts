import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { mergeMediaImages, parseMediaImages } from "../../agent/media";
import { requestChatMedia, type MediaConnection, type MediaPageSnapshot } from "../utils/chatMedia";
import { createChatMediaRetry } from "../utils/chatMediaRetry";
import type { ConversationMessage } from "../types/appTypes";

type Item = { images: MediaImage[]; revision: number };

export function useChatMediaSnapshot(options: MediaConnection & {
  backendId: string; sessionId: string; messages: ConversationMessage[]; identity?: MediaIdentity; pendingItemId?: string;
}) {
  const scope = JSON.stringify([options.identity?.storeId, options.identity?.subjectId, options.backendId, options.sessionId]);
  const session = JSON.stringify([options.backendId, options.sessionId]);
  const [viewport, setViewport] = useState<{ session: string; ids: string[]; count: number } | null>(null);
  const [state, setState] = useState<{ scope: string; items: Record<string, Item> }>({ scope, items: {} });
  const [retry, setRetry] = useState<() => void>();
  const activeScope = useRef("");
  const lastConnection = useRef("");
  const connectionScope = JSON.stringify([scope, options.runnerUrl, options.runnerToken]);
  activeScope.current = connectionScope;
  const measured = viewport?.session === session ? viewport : null;
  const count = options.messages.length;
  // Until the next layout, include outgoing photos appended since the last measurement.
  const recentIds = options.messages.slice(Math.max(measured?.count ?? 0, count - 20)).flatMap((message) =>
    message.itemId && (!measured || (message.role === "user" && message.images?.length && message.mediaSnapshotRevision === undefined))
      ? [message.itemId] : []);
  const visibleIds = [...new Set([...(measured?.ids || []), ...recentIds])].slice(-64);
  // The Runner may not have recorded the operation yet. Query it when the send settles.
  const itemIdsKey = JSON.stringify(visibleIds.filter((id) => id !== options.pendingItemId));
  useEffect(() => {
    setRetry(undefined);
    const scrolling = measured && !recentIds.length && lastConnection.current === connectionScope;
    lastConnection.current = connectionScope;
    if (!options.identity || !options.sessionId) return;
    const controller = new AbortController();
    let attempts = 0;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const itemIds = JSON.parse(itemIdsKey) as string[];
    if (!itemIds.length) return;
    const refresh = async () => {
      if (controller.signal.aborted || inFlight || activeScope.current !== connectionScope || AppState.currentState !== "active") return;
      clearTimeout(timer);
      setRetry(undefined);
      inFlight = true;
      try {
        const snapshot = await requestChatMedia<MediaPageSnapshot>(options, "/snapshot", {
          backendId: options.backendId, sessionId: options.sessionId, itemIds,
        }, controller.signal);
        if (controller.signal.aborted || activeScope.current !== connectionScope) return;
        if (!snapshot.storeId || !snapshot.subjectId || !Array.isArray(snapshot.items)) throw new Error("Invalid media snapshot");
        if (snapshot.storeId !== options.identity!.storeId || snapshot.subjectId !== options.identity!.subjectId) return;
        const updates = snapshot.items.map((item) => {
          if (!item || typeof item.itemId !== "string" || !Number.isSafeInteger(item.snapshotRevision) || !Array.isArray(item.images)) {
            throw new Error("Invalid media snapshot item");
          }
          const images = parseMediaImages(item.images);
          if (images.length !== Math.min(item.images.length, 8)) throw new Error("Invalid media descriptor");
          return { ...item, images };
        });
        recovery.reset();
        setState((current) => {
          const items: Record<string, Item> = current.scope === scope ? { ...current.items } : {};
          for (const item of updates) {
            if (!itemIds.includes(item.itemId)) continue;
            const previous = items[item.itemId];
            if (previous && previous.revision > item.snapshotRevision) continue;
            items[item.itemId] = { images: mergeMediaImages(previous?.images || [], item.images), revision: item.snapshotRevision };
          }
          // Only the viewport and nearby pages need a metadata working set.
          const keys = Object.keys(items);
          for (const key of keys.slice(0, Math.max(0, keys.length - 128))) if (!itemIds.includes(key)) delete items[key];
          return { scope, items };
        });
        if (updates.some((item) => item.images.some((image) => image.status === "importing")) && attempts++ < 60) {
          timer = setTimeout(() => void refresh(), 2_000);
        }
      } catch (error) {
        if (!controller.signal.aborted) recovery.failed(error);
      } finally { inFlight = false; }
    };
    const recovery = createChatMediaRetry(refresh, (retry) => setRetry(() => retry));
    if (scrolling) timer = setTimeout(refresh, 150);
    else void refresh();
    let previous = AppState.currentState;
    const foreground = AppState.addEventListener("change", (status) => {
      if (previous !== "active" && status === "active" && !recovery.waiting) void refresh();
      previous = status;
    });
    return () => { controller.abort(); recovery.reset(); clearTimeout(timer); foreground.remove(); };
  }, [scope, itemIdsKey, options.runnerUrl, options.runnerToken]);
  const items = state.scope === scope ? state.items : {};
  const imagesForMessage = (message: ConversationMessage) => {
    const current = message.itemId && message.itemId !== options.pendingItemId ? items[message.itemId] : undefined;
    if (current && current.revision >= (message.mediaSnapshotRevision || 0)) return mergeMediaImages(message.images || [], current.images);
    return message.images || [];
  };
  const onVisible = useCallback((ids: string[]) => setViewport((current) => {
    const bounded = [...new Set(ids)].slice(0, 64);
    return current?.session === session && current.count === count && JSON.stringify(current.ids) === JSON.stringify(bounded)
      ? current : { session, ids: bounded, count };
  }), [session, count]);
  // Text-only rows entering the viewport don't need to invalidate the list.
  const imageIds = useMemo(() => new Set(options.messages.filter((message) => message.images?.length)
    .map((message) => message.itemId)), [options.messages]);
  const imageItems = useMemo(() => JSON.stringify(Object.entries(items)
    .filter(([id, item]) => imageIds.has(id) || item.images.length)), [items, imageIds]);
  const visibleImages = visibleIds.filter((id) => imageIds.has(id) || items[id]?.images.length);
  const revisionKey = `${scope}|${options.pendingItemId || ""}|${imageItems}|${JSON.stringify(visibleImages)}`;
  return { retry, imagesForMessage, onVisible, isVisible: (message: ConversationMessage) => visibleIds.includes(message.itemId || ""), revisionKey };
}
