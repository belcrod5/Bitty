import { useCallback, useRef } from "react";

export function usePanelHydrationGuard() {
  const latest = useRef(new Map<string, { pending: boolean; signal?: AbortSignal }>());

  const invalidatePanelHydration = useCallback((panelId: string) => {
    latest.current.delete(panelId);
  }, []);

  const beginPanelHydration = useCallback((panelId: string, signal?: AbortSignal) => {
    const request = { pending: true, signal };
    latest.current.set(panelId, request);
    return {
      isCurrent: () => latest.current.get(panelId) === request && !signal?.aborted,
      // 履歴の取得後も、遅れて届く live state の判定には同じリクエストを使う。
      finish: () => { request.pending = false; },
    };
  }, []);

  const isPanelHydrationPending = useCallback((panelId: string) => {
    const request = latest.current.get(panelId);
    return !!request?.pending && !request.signal?.aborted;
  }, []);

  return { beginPanelHydration, invalidatePanelHydration, isPanelHydrationPending };
}
