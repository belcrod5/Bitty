import { AppState } from "react-native";
import { addNetworkStateListener, getNetworkStateAsync } from "../networkState";

const delays = [1_000, 3_000, 10_000];
const pending = new Set<() => void>();
let connected: boolean | undefined;
let generation = 0;
let foreground: ReturnType<typeof AppState.addEventListener> | undefined;
let network: ReturnType<typeof addNetworkStateListener> | undefined;

function resume() {
  if (connected !== false) for (const retry of [...pending]) retry();
}

// A whole viewport can fail together. Only check the network once for the group.
function watch(retry: () => void) {
  pending.add(retry);
  if (network) return;
  const current = ++generation;
  let checks = 0;
  const update = (online: boolean) => {
    const restored = connected === false && online;
    connected = online;
    if (restored) resume();
  };
  const check = () => {
    const id = ++checks;
    void getNetworkStateAsync().then((state) => {
      if (id === checks && current === generation && "isConnected" in state && typeof state.isConnected === "boolean") {
        update(state.isConnected);
      }
    }).catch(() => {});
  };
  let previous = AppState.currentState;
  foreground = AppState.addEventListener("change", (state) => {
    const returning = current === generation && previous !== "active" && state === "active";
    previous = state;
    if (returning && connected === false) check();
    else if (returning) resume();
  });
  network = addNetworkStateListener((state: { isConnected?: boolean } = {}) => {
    if (current !== generation || state.isConnected === undefined) return;
    checks++; // A native event supersedes a slower in-flight query.
    update(state.isConnected);
  });
  if (connected === undefined) check();
}

function unwatch(retry: () => void) {
  if (!pending.delete(retry) || pending.size) return;
  generation++;
  foreground?.remove();
  network?.remove();
  foreground = network = undefined;
  connected = undefined;
}

export function createChatMediaRetry(load: () => void, showRetry: (retry: () => void) => void) {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let manual: (() => void) | undefined;
  const clear = () => {
    manual = undefined;
    clearTimeout(timer);
    unwatch(run);
  };
  const run = () => {
    if (!manual) return;
    if (connected === false) { showRetry(manual); return; }
    if (AppState.currentState === "background" || AppState.currentState === "inactive") return;
    clear();
    attempt++;
    load();
  };
  return {
    get waiting() { return !!manual; },
    reset() { clear(); attempt = 0; },
    failed(error?: unknown) {
      if (manual) return;
      const retry = () => {
        if (manual !== retry) return;
        clear();
        attempt = 0;
        load();
      };
      manual = retry;
      const { status, manualOnly } = (error ?? {}) as { status?: number; manualOnly?: boolean };
      if (manualOnly || attempt >= delays.length || (status && status >= 400 && status < 500 && ![408, 409, 429].includes(status))) {
        showRetry(retry);
        return;
      }
      watch(run);
      timer = setTimeout(run, delays[attempt]);
    },
  };
}
