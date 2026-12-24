import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { AlarmScreen } from "./AlarmScreen";
import { defaults, type AlarmView } from "./alarmModel";
import { observeAlarms, syncAlarms } from "./alarmService";

jest.mock("../app/keyboardController", () => ({
  KeyboardAvoidingView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-community/datetimepicker", () => "DateTimePicker");
jest.mock("./alarmService", () => ({
  observeAlarms: jest.fn(), syncAlarms: jest.fn(),
}));

const mockOpenSettingsScreen = jest.fn();
jest.mock("../app/contexts/AppShellContext", () => ({ useAppShell: () => ({ openSettingsScreen: mockOpenSettingsScreen }) }));

const auth = { runnerUrl: "https://runner", runnerToken: "test" };
jest.mock("../app/contexts/AppSettingsContext", () => ({ useAppSettings: () => auth }));

const snapshot: AlarmView = {
  storeId: "store", revision: "v1", applied: true, armedAt: {},
  authorized: true, states: {}, groups: [{ id: "school", label: "登校日", enabled: false }],
  alarms: [{ ...defaults, id: "a", label: "起床", groupId: "school" }],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(syncAlarms).mockResolvedValue(snapshot);
  jest.mocked(observeAlarms).mockImplementation((_auth, receive) => {
    receive(snapshot);
    return () => {};
  });
});

test("group toggle keeps the individual switch on and sends one group change", async () => {
  const view = await render(<AlarmScreen />);
  const group = await view.findByLabelText("登校日を一括切替");
  expect(group.props.value).toBe(false);
  expect(view.getByLabelText("07:00起床").props.value).toBe(true);
  await fireEvent(group, "valueChange", true);
  expect(syncAlarms).toHaveBeenCalledWith(auth, { baseRevision: "v1", action: "update_group", id: "school", enabled: true });
  expect(syncAlarms).toHaveBeenCalledTimes(2);
});

test("adding from a group keeps that group and sends the selected repeat days", async () => {
  const view = await render(<AlarmScreen />);
  await fireEvent.press(await view.findByText("＋ このグループに追加"));
  await fireEvent.changeText(view.getByLabelText("ラベル"), "着替え");
  await fireEvent.press(view.getByLabelText("金曜日"));
  await fireEvent.press(view.getByLabelText("月曜日"));
  await fireEvent.press(view.getByText("保存"));
  await waitFor(() => expect(syncAlarms).toHaveBeenCalledTimes(2));
  expect(syncAlarms).toHaveBeenCalledWith(auth, { baseRevision: "v1",
    action: "create", ...defaults, groupId: "school", label: "着替え", weekdays: [1, 5],
  });
});

test("returns to Settings from the alarm list", async () => {
  const view = await render(<AlarmScreen />);
  await fireEvent.press(view.getByText("‹ 設定"));
  expect(mockOpenSettingsScreen).toHaveBeenCalledTimes(1);
});
