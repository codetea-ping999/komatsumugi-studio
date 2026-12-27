import { useState } from "react";
import { useT } from "../i18n";
import { requestJson } from "../studioClient";

export type Model3DOptimizeSettings = {
  target_triangles: number;
  distance_levels: boolean;
  collision: boolean;
};

type BlenderStatus = {
  available: boolean;
  version: string | null;
  problem: "not_found" | "too_old" | "not_working" | null;
};

const minTriangles = 100;
const maxTriangles = 1_000_000;

const problemText: Record<NonNullable<BlenderStatus["problem"]>, string> = {
  not_found: "このパソコンに Blender が見つかりません。blender.org から 4.2 以降を入れて、もう一度確かめてください。",
  too_old: "入っている Blender が古いため使えません。4.2 以降に更新してください。",
  not_working: "Blender を起動できませんでした。Blender を一度開いて、動くか確かめてください。",
};

/** Reduces triangles and makes distance and collision shapes with the local Blender. */
export function Model3DOptimize({ triangleCount, disabled, onOptimize }: {
  triangleCount: number;
  disabled: boolean;
  onOptimize: (settings: Model3DOptimizeSettings) => void;
}) {
  const t = useT();
  const [blender, setBlender] = useState<BlenderStatus | "checking" | "failed" | null>(null);
  const [targetText, setTargetText] = useState(
    String(Math.min(maxTriangles, Math.max(minTriangles, Math.round(triangleCount / 2)))),
  );
  const [distance, setDistance] = useState(false);
  const [collision, setCollision] = useState(true);
  const target = Number(targetText);
  const valid = Number.isInteger(target) && target >= minTriangles && target <= maxTriangles;
  const reduces = target < triangleCount;
  // The first distance version is half of the result, and needs a hundred of its own.
  const canMakeDistance = Math.min(target, triangleCount) >= minTriangles * 2;
  const useful = reduces || collision || (distance && canMakeDistance);
  const ready = blender !== null && typeof blender === "object" && blender.available;

  async function check(): Promise<void> {
    setBlender("checking");
    try {
      setBlender((await requestJson<{ blender: BlenderStatus }>("/generate/3d-tools")).blender);
    } catch {
      setBlender("failed");
    }
  }

  return (
    <details
      className="model3d-finish"
      onToggle={(event) => {
        if (event.currentTarget.open && blender === null) void check();
      }}
    >
      <summary>{t("ゲーム用に軽くする（Blender）")}</summary>
      <p className="field-help">
        {t("このパソコンの Blender を裏で使い、面の数を減らします。元の作品は残り、新しい作品としてできます。骨や動きの入ったモデルには使えません。")}
      </p>
      {blender === "checking" ? <p role="status">{t("Blender を確かめています…")}</p> : null}
      {blender === "failed" || (typeof blender === "object" && blender?.problem) ? (
        <div className="readiness-banner is-warning" role="alert">
          <p>
            {t(blender === "failed" ? "Blender があるか確かめられませんでした。" : problemText[blender!.problem!])}
          </p>
          <button type="button" className="secondary-button" onClick={() => void check()}>
            {t("もう一度確かめる")}
          </button>
        </div>
      ) : null}
      {ready ? (
        <>
          <label className="field-group">
            <span>{t("面の数（今は {count}）", { count: triangleCount.toLocaleString() })}</span>
            <input
              type="number"
              inputMode="numeric"
              min={minTriangles}
              max={maxTriangles}
              step={1}
              value={targetText}
              disabled={disabled}
              aria-invalid={!valid}
              aria-describedby="model3d-optimize-target"
              onChange={(event) => setTargetText(event.target.value)}
            />
            <small id="model3d-optimize-target" className="field-help" role={valid ? undefined : "alert"}>
              {valid
                ? reduces
                  ? t("少ないほど軽くなり、形は粗くなります。")
                  : t("今の数以上なので、面は減らしません。")
                : t("100 から 1000000 までの整数を入れてください。")}
            </small>
          </label>
          <div className="feedback-toggles">
            <label>
              <input
                type="checkbox"
                checked={collision}
                disabled={disabled}
                onChange={(event) => setCollision(event.target.checked)}
              />
              <span>{t("当たり判定用の形も作る（全体を包む簡単な形）")}</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={distance && canMakeDistance}
                disabled={disabled || !canMakeDistance}
                onChange={(event) => setDistance(event.target.checked)}
              />
              <span>{t("遠くで使う軽い形も作る（半分と 4 分の 1。Godot では不要）")}</span>
            </label>
          </div>
          <button
            type="button"
            className="secondary-button"
            disabled={disabled || !valid || !useful}
            onClick={() =>
              onOptimize({ target_triangles: target, distance_levels: distance && canMakeDistance, collision })
            }
          >
            {t("軽くしたモデルを作る")}
          </button>
        </>
      ) : null}
    </details>
  );
}
