import { useAppSettings } from "../contexts/AppSettingsContext";
import { effortOptionsForModel, REASONING_LABELS } from "../modelOptions";
import type { ReasoningEffort } from "../utils/settingsParsers";
import { SettingsSelect } from "./SettingsSelect";

type Props = {
  purpose: string;
  description?: string;
  model: string;
  effort: ReasoningEffort;
  onChange: (model: string, effort: ReasoningEffort) => void;
};

export function CodexModelSettings({ purpose, description, model, effort, onChange }: Props) {
  const { modelOptions } = useAppSettings();
  const models = modelOptions.filter((option) =>
    option.backendId === "codex" && option.selectable !== false && effortOptionsForModel(option).length > 0
  );
  const selected = models.find((option) => option.modelId === model);
  const efforts = selected ? effortOptionsForModel(selected) : (["low"] as const);

  return (
    <>
      <SettingsSelect
        icon="text-outline"
        label={`${purpose}モデル`}
        description={description}
        options={models.map((option) => ({ value: option.modelId, label: option.label }))}
        selectedValue={model}
        selectedLabel={model === "gpt-6-luna" ? "GPT-6 Luna" : model}
        onSelect={(next) => {
          const supported = effortOptionsForModel(models.find((option) => option.modelId === next));
          onChange(next, supported.includes(effort) ? effort : supported[0] || "low");
        }}
      />
      <SettingsSelect
        icon="bulb-outline"
        label={`${purpose}の推論レベル`}
        description="選択したモデルに対応する推論レベル"
        options={efforts.map((value) => ({ value, label: REASONING_LABELS[value] }))}
        selectedValue={effort}
        onSelect={(next) => onChange(model, next)}
      />
    </>
  );
}
