import { useCallback, useEffect, useRef } from "react";

type Hydration = {
  pending: boolean;
  signal?: AbortSignal;
  wake?: () => void;
  resumedGeneration?: number;
};

export function usePanelHydrationGuard() {
  const latest = useRef(new Map<string, Hydration>());

  const invalidatePanelHydration = useCallback((panelId: string) => {
    latest.current.get(panelId)?.wake?.();
    latest.current.delete(panelId);
  }, []);

  useEffect(() => () => {
    for (const panelId of latest.current.keys()) invalidatePanelHydration(panelId);
  }, [invalidatePanelHydration]);

  const beginPanelHydration = useCallback((panelId: string, signal?: AbortSignal) => {
    invalidatePanelHydration(panelId);
    const request: Hydration = { pending: true, signal };
    latest.current.set(panelId, request);
    const isLatest = () => latest.current.get(panelId) === request;
    return {
      isLatest,
      isCurrent: () => isLatest() && !signal?.aborted,
      waitForRetry: (delayMs: number) => new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", wake);
          request.wake = undefined;
          resolve();
        };
        const timer = setTimeout(wake, delayMs);
        request.wake = wake;
        signal?.addEventListener("abort", wake);
      }),
      // 履歴の取得後も、遅れて届く live state の判定には同じリクエストを使う。
      finish: () => { request.pending = false; },
    };
  }, [invalidatePanelHydration]);

  const resumePanelRetry = useCallback((panelId: string, generation: number) => {
    const request = latest.current.get(panelId);
    if (!request?.wake) return;
    request.resumedGeneration = generation;
    request.wake();
  }, []);

  const isPanelHydrationPending = useCallback((panelId: string, generation?: number) => {
    const request = latest.current.get(panelId);
    // ready で再試行した直後は、デバウンス済みの同じ ready で再取得しない。
    return !!request && !request.signal?.aborted &&
      (request.pending || (generation !== undefined && request.resumedGeneration === generation));
  }, []);

  return { beginPanelHydration, invalidatePanelHydration, isPanelHydrationPending, resumePanelRetry };
}
