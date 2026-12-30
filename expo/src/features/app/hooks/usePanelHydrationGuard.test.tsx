import { renderHook } from "@testing-library/react-native";
import { usePanelHydrationGuard } from "./usePanelHydrationGuard";

describe("usePanelHydrationGuard", () => {
  it("tracks only the latest request and still accepts its live state after it finishes", async () => {
    const { result } = await renderHook(() => usePanelHydrationGuard());
    const first = result.current.beginPanelHydration("popup");
    const second = result.current.beginPanelHydration("popup");
    first.finish();

    expect(first.isCurrent()).toBe(false);
    expect(result.current.isPanelHydrationPending("popup")).toBe(true);
    second.finish();
    expect(result.current.isPanelHydrationPending("popup")).toBe(false);
    expect(second.isCurrent()).toBe(true);
  });

  it("invalidates pending hydration without affecting another panel", async () => {
    const { result } = await renderHook(() => usePanelHydrationGuard());
    const popup = result.current.beginPanelHydration("popup");
    const preview = result.current.beginPanelHydration("preview");
    result.current.invalidatePanelHydration("popup");

    expect(popup.isCurrent()).toBe(false);
    expect(result.current.isPanelHydrationPending("popup")).toBe(false);
    expect(preview.isCurrent()).toBe(true);
    expect(result.current.isPanelHydrationPending("preview")).toBe(true);
  });
});
