import { act, renderHook } from "@testing-library/react-native";
import { Linking } from "react-native";
import { clearPendingVoiceOrchestratorId, getPendingVoiceOrchestratorId } from "../utils/pendingVoiceNavigation";
import { useWidgetDeepLinks } from "./useWidgetDeepLinks";

const alarms = "bitty://settings/alarms";

function receiveURL(url: string) {
  const [, listener] = jest.mocked(Linking.addEventListener).mock.calls[0];
  listener({ url });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(Linking.getInitialURL).mockResolvedValue(null);
});
afterEach(() => {
  clearPendingVoiceOrchestratorId(getPendingVoiceOrchestratorId());
});

test.each(["initial", "event"])("alarm widget %s URL opens alarms and closes the drawer and chat popup", async source => {
  if (source === "initial") jest.mocked(Linking.getInitialURL).mockResolvedValue(alarms);
  const actions = { closeDrawer: jest.fn(), requestPopupClose: jest.fn(), setActiveScreen: jest.fn() };
  const view = await renderHook(() => useWidgetDeepLinks(actions));
  if (source === "event") await act(async () => receiveURL(alarms));
  await view.rerender({});
  expect(actions.closeDrawer).toHaveBeenCalledTimes(1);
  expect(actions.requestPopupClose).toHaveBeenCalledTimes(1);
  expect(actions.setActiveScreen.mock.calls).toEqual([["alarms"]]);
  expect(getPendingVoiceOrchestratorId()).toBe("");
});

test("unrelated URLs leave navigation alone and voice links still target the orchestrator", async () => {
  const actions = { closeDrawer: jest.fn(), requestPopupClose: jest.fn(), setActiveScreen: jest.fn() };
  await renderHook(() => useWidgetDeepLinks(actions));
  await act(async () => {
    for (const url of ["https://settings/alarms", "bitty://settings/alarms?edit=1", "bitty://", "bitty://voice/main"]) {
      receiveURL(url);
    }
  });
  expect(actions.setActiveScreen).not.toHaveBeenCalled();
  expect(actions.closeDrawer).not.toHaveBeenCalled();
  expect(actions.requestPopupClose).not.toHaveBeenCalled();
  expect(getPendingVoiceOrchestratorId()).toBe("main");
});
