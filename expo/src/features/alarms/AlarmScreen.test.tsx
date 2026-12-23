import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { AlarmScreen } from "./AlarmScreen";
import { defaults, type AlarmSnapshot } from "./alarmModel";
import { listAlarms, prepareAlarm } from "./alarmService";

jest.mock("../app/keyboardController", () => ({
  KeyboardAvoidingView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));
jest.mock("@react-native-community/datetimepicker", () => "DateTimePicker");
jest.mock("./alarmService", () => ({
  listAlarms: jest.fn(), observeAlarms: jest.fn(), prepareAlarm: jest.fn(),
}));

const snapshot: AlarmSnapshot = {
  authorized: true, states: {}, groups: [{ id: "school", label: "登校日", enabled: false }],
  alarms: [{ ...defaults, id: "a", label: "起床", groupId: "school" }],
};
const execute = jest.fn(async () => ({ id: "a" }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(listAlarms).mockResolvedValue(snapshot);
  jest.mocked(prepareAlarm).mockReturnValue({ summary: "", execute });
});

test("group toggle keeps the individual switch on and sends one group change", async () => {
  const view = await render(<AlarmScreen onBack={jest.fn()} />);
  const group = await view.findByLabelText("登校日を一括切替");
  expect(group.props.value).toBe(false);
  expect(view.getByLabelText("07:00起床").props.value).toBe(true);
  await fireEvent(group, "valueChange", true);
  expect(prepareAlarm).toHaveBeenCalledWith(snapshot, { action: "update_group", id: "school", enabled: true });
  expect(execute).toHaveBeenCalledTimes(1);
});

test("adding from a group keeps that group and sends the selected repeat days", async () => {
  const view = await render(<AlarmScreen onBack={jest.fn()} />);
  await fireEvent.press(await view.findByText("＋ このグループに追加"));
  await fireEvent.changeText(view.getByLabelText("ラベル"), "着替え");
  await fireEvent.press(view.getByLabelText("金曜日"));
  await fireEvent.press(view.getByLabelText("月曜日"));
  await fireEvent.press(view.getByText("保存"));
  await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
  expect(prepareAlarm).toHaveBeenCalledWith(snapshot, {
    action: "create", ...defaults, groupId: "school", label: "着替え", weekdays: [1, 5],
  });
});
