import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useRef } from "react";
import { AppState, DeviceEventEmitter, Platform } from "react-native";

export type AutomaticCallerStatus = {
  enabled: boolean;
  entries: { phone: string; name: string; automatic?: boolean; lookedUpAt?: number }[];
  error: string;
  pending: number;
  lastResult?: string;
};

type CallerDirectory = {
  getStatus(): Promise<"enabled" | "disabled" | "unknown">;
  openSettings(): Promise<void>;
  // Omit for legacy callers, pass "" to create or the current name to recheck.
  setEntry(phone: string, name: string, expectedName?: string): Promise<void>;
  renameEntry(phone: string, previousName: string, name: string): Promise<void>;
  removeEntry(phone: string, name: string): Promise<void>;
  setAutomatic(enabled: boolean): Promise<void>;
  syncAutomatic(): Promise<void>;
  getAutomaticStatus(): Promise<AutomaticCallerStatus>;
};

export const callerDirectory = Platform.OS === "ios"
  ? requireOptionalNativeModule<CallerDirectory>("BittyCallerDirectory")
  : null;

export const CALLER_SYNC_FINISHED = "BittyCallerSyncFinished";

export function useAutomaticCallerSync(ready: boolean) {
  const syncing = useRef(false);
  useEffect(() => {
    const directory = callerDirectory;
    if (!ready || !directory?.syncAutomatic) return;
    const sync = async () => {
      if (syncing.current || AppState.currentState !== "active") return;
      syncing.current = true;
      try {
        await directory.syncAutomatic();
      } catch {
        // Native status retains the error for the settings screen.
      } finally {
        syncing.current = false;
        DeviceEventEmitter.emit(CALLER_SYNC_FINISHED);
      }
    };
    void sync();
    const timer = setInterval(sync, 20_000);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") void sync();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [ready]);
}
