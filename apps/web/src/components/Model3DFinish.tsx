import { useState } from "react";
import { useT } from "../i18n";
import "./Model3DFinish.css";

export type Model3DFinishSettings = {
  height_m: number;
  up_axis: "y" | "z" | "-z";
  yaw_degrees: number;
};

const upOptions: { value: Model3DFinishSettings["up_axis"]; label: string }[] = [
  { value: "y", label: "変えない" },
  { value: "z", label: "手前に倒れているのを起こす" },
  { value: "-z", label: "奥に倒れているのを起こす" },
];

const minHeight = 0.01;
const maxHeight = 100;

/** Sets a real height, stands the model up and puts it on the floor, as a new item. */
export function Model3DFinish({ height, disabled, onFinish }: {
  height: number | null;
  disabled: boolean;
  onFinish: (settings: Model3DFinishSettings) => void;
}) {
  const t = useT();
  const [heightText, setHeightText] = useState(height ? String(Number(height.toFixed(2)) || minHeight) : "1");
  const [upAxis, setUpAxis] = useState<Model3DFinishSettings["up_axis"]>("y");
  const [yaw, setYaw] = useState(0);
  const value = Number(heightText);
  const valid = heightText.trim() !== "" && value >= minHeight && value <= maxHeight;

  return (
    <details className="model3d-finish">
      <summary>{t("ゲーム用に大きさと向きを整える")}</summary>
      <p className="field-help">
        {t("高さをメートルで決め、足元を床に合わせます。元の作品は残り、新しい作品としてできます。骨の入ったモデルには使えません。")}
      </p>
      <div className="field-grid field-grid--controls">
        <label className="field-group">
          <span>{t("高さ（m）")}</span>
          <input
            type="number"
            inputMode="decimal"
            min={minHeight}
            max={maxHeight}
            step="any"
            value={heightText}
            disabled={disabled}
            aria-invalid={!valid}
            aria-describedby={valid ? undefined : "model3d-finish-height"}
            onChange={(event) => setHeightText(event.target.value)}
          />
          {valid ? null : (
            <small id="model3d-finish-height" className="field-help" role="alert">
              {t("0.01 から 100 までの数字を入れてください。")}
            </small>
          )}
        </label>
        <label className="field-group">
          <span>{t("起こす向き")}</span>
          <select
            value={upAxis}
            disabled={disabled}
            onChange={(event) => setUpAxis(event.target.value as Model3DFinishSettings["up_axis"])}
          >
            {upOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
          </select>
        </label>
        <label className="field-group">
          <span>{t("横に回す")}</span>
          <select value={yaw} disabled={disabled} onChange={(event) => setYaw(Number(event.target.value))}>
            <option value={0}>{t("回さない")}</option>
            <option value={90}>{t("右を向ける")}</option>
            <option value={180}>{t("後ろを向ける")}</option>
            <option value={270}>{t("左を向ける")}</option>
          </select>
        </label>
      </div>
      <button
        type="button"
        className="secondary-button"
        disabled={disabled || !valid}
        onClick={() => onFinish({ height_m: value, up_axis: upAxis, yaw_degrees: yaw })}
      >
        {t("整えたモデルを作る")}
      </button>
    </details>
  );
}
