import { requireOptionalNativeModule } from "expo-modules-core";
import { Platform } from "react-native";

type CallerDirectory = {
  getStatus(): Promise<"enabled" | "disabled" | "unknown">;
  openSettings(): Promise<void>;
  setEntry(phone: string, name: string): Promise<void>;
};

export const callerDirectory = Platform.OS === "ios"
  ? requireOptionalNativeModule<CallerDirectory>("BittyCallerDirectory")
  : null;
