import { fireEvent, render } from "@testing-library/react-native";
import { UserInputForm } from "./UserInputForm";

const questions = [
  { id: "choice", header: "Choice", question: "Which?", isOther: false, isSecret: false,
    options: [{ label: "A", description: "First" }, { label: "B", description: "Second" }] },
  { id: "secret", header: "Secret", question: "Password?", isOther: false, isSecret: true, options: null },
];
test("inline answers support choices and free text for every question, mask secrets, and preserve failed drafts", async () => {
  const onDecide = jest.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const screen = await render(<UserInputForm questions={questions} onDecide={onDecide} />);
  expect(screen.getByLabelText("Password?").props.secureTextEntry).toBe(true);
  await fireEvent.press(screen.getByText("B"));
  await fireEvent.changeText(screen.getByLabelText("Which?"), "my own answer");
  await fireEvent.changeText(screen.getByLabelText("Password?"), "private answer");
  await screen.rerender(<UserInputForm questions={questions.map((question) => ({ ...question }))} onDecide={onDecide} />);
  await fireEvent.press(screen.getByText("回答する"));
  expect(screen.getByText("offline")).toBeTruthy();
  expect(screen.getByLabelText("Which?").props.value).toBe("my own answer");
  expect(screen.getByLabelText("Password?").props.value).toBe("private answer");
  await fireEvent.press(screen.getByText("回答する"));
  expect(onDecide).toHaveBeenLastCalledWith({ answers: { choice: { answers: ["my own answer"] }, secret: { answers: ["private answer"] } } });
  expect(onDecide).toHaveBeenCalledTimes(2);
});
