import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { MediaIdentity, MediaImage } from "../../agent/media";
import { mergeMediaImages, parseMediaImages } from "../../agent/media";
import { requestChatMedia, type MediaConnection, type MediaPageSnapshot } from "../utils/chatMedia";
import type { ConversationMessage } from "../types/appTypes";

type Item = { images: MediaImage[]; revision: number };

export function useChatMediaSnapshot(options: MediaConnection & {
  backendId: string; sessionId: string; messages: ConversationMessage[]; identity?: MediaIdentity; pendingItemId?: string;
}) {
  const scope = JSON.stringify([options.identity?.storeId, options.identity?.subjectId, options.backendId, options.sessionId]);
  const session = JSON.stringify([options.backendId, options.sessionId]);
  const [viewport, setViewport] = useState<{ session: string; ids: string[]; count: number } | null>(null);
  const [state, setState] = useState<{ scope: string; items: Record<string, Item> }>({ scope, items: {} });
  const activeScope = useRef("");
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
    if (!options.identity || !options.sessionId) return;
    let disposed = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const itemIds = JSON.parse(itemIdsKey) as string[];
    if (!itemIds.length) return;
    const refresh = async () => {
      if (disposed || activeScope.current !== connectionScope || AppState.currentState !== "active") return;
      try {
        const snapshot = await requestChatMedia<MediaPageSnapshot>(options, "/snapshot", {
          backendId: options.backendId, sessionId: options.sessionId, itemIds,
        });
        if (disposed || activeScope.current !== connectionScope || snapshot.storeId !== options.identity!.storeId || snapshot.subjectId !== options.identity!.subjectId) return;
        setState((current) => {
          const items: Record<string, Item> = current.scope === scope ? { ...current.items } : {};
          for (const item of snapshot.items) {
            if (!itemIds.includes(item.itemId) || !Number.isSafeInteger(item.snapshotRevision)) continue;
            const previous = items[item.itemId];
            if (previous && previous.revision > item.snapshotRevision) continue;
            items[item.itemId] = { images: mergeMediaImages(previous?.images || [], parseMediaImages(item.images)), revision: item.snapshotRevision };
          }
          // Only the viewport and nearby pages need a metadata working set.
          const keys = Object.keys(items);
          for (const key of keys.slice(0, Math.max(0, keys.length - 128))) if (!itemIds.includes(key)) delete items[key];
          return { scope, items };
        });
        if (snapshot.items.some((item) => item.images.some((image) => image.status === "importing")) && attempts++ < 60) {
          timer = setTimeout(() => void refresh(), 2_000);
        }
      } catch { /* Text remains usable while media metadata is unavailable. */ }
    };
    void refresh();
    const foreground = AppState.addEventListener("change", (status) => { if (status === "active") void refresh(); });
    return () => { disposed = true; clearTimeout(timer); foreground.remove(); };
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
  return { imagesForMessage, onVisible, isVisible: (message: ConversationMessage) => visibleIds.includes(message.itemId || ""), revisionKey };
}
