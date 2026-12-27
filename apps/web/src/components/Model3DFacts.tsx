import { createOutputUrl } from "../studioClient";
import { formatDimensions, readCompanions, readModel3DFacts } from "../lib/model3d";
import { useT } from "../i18n";
import { GlbViewer } from "./GlbViewer";
import { Model3DFinish, type Model3DFinishSettings } from "./Model3DFinish";
import { Model3DOptimize, type Model3DOptimizeSettings } from "./Model3DOptimize";
import { meshShapeOptions } from "./promptFormConfig";

/** One way to make a new work out of this one. */
export type Model3DRework =
  | { task_type: "finish-3d"; params: Model3DFinishSettings }
  | { task_type: "optimize-3d"; params: Model3DOptimizeSettings };

const companionLabels = {
  lod1: "遠くで使う形（中）",
  lod2: "遠くで使う形（遠）",
  collision: "当たり判定用の形",
};

type Model3DFactsPanelProps = {
  metadata: Record<string, unknown> | null | undefined;
  outputPath: string | null;
  isBusy?: boolean;
  onRework?: (work: Model3DRework) => void;
};

/**
 * Mesh facts, interactive viewer and GLB download for a 3D asset. The stage
 * keeps showing the PNG preview.
 */
export function Model3DFactsPanel({ metadata, outputPath, isBusy = false, onRework }: Model3DFactsPanelProps) {
  const t = useT();
  const facts = readModel3DFacts(metadata);
  const provenance = metadata?.provenance as Record<string, unknown> | undefined;
  const companions = readCompanions(metadata, outputPath);
  const glbUrl = createOutputUrl(outputPath);

  return (
    <section className="form-section model3d-facts" aria-labelledby="model3d-facts-title">
      <div className="form-section__header">
        <div>
          <h3 id="model3d-facts-title">{t("3D の情報")}</h3>
          <p>{t("「回して見る」で、GLB をこの画面で回して確認できます。")}</p>
        </div>
        {glbUrl ? (
          <a className="secondary-button" href={glbUrl} download>
            {t("GLB をダウンロード")}
          </a>
        ) : null}
      </div>
      {provenance?.shape_source === "fallback" ? (
        <p className="readiness-banner is-warning">
          {t("言葉から形を決められなかったので「{shape}」にしました。箱・球・円柱・円錐・ドーナツ型・結晶から選べます。", {
            shape: t(meshShapeOptions.find((option) => option.value === provenance.shape)?.label ?? ""),
          })}
        </p>
      ) : null}
      <GlbViewer key={glbUrl} url={glbUrl} />
      {onRework ? (
        <Model3DFinish
          height={facts?.dimensions?.[1] ?? null}
          disabled={isBusy}
          onFinish={(params) => onRework({ task_type: "finish-3d", params })}
        />
      ) : null}
      {onRework && facts && facts.triangleCount > 0 ? (
        <Model3DOptimize
          key={outputPath}
          triangleCount={facts.triangleCount}
          disabled={isBusy}
          onOptimize={(params) => onRework({ task_type: "optimize-3d", params })}
        />
      ) : null}
      {companions.length > 0 ? (
        <div>
          <h4>{t("一緒に作った形")}</h4>
          <p className="field-help">{t("ゲーム用に書き出すと、この形も入ります。")}</p>
          <ul>
            {companions.map((item) => (
              <li key={item.role}>
                <a href={createOutputUrl(item.path) ?? undefined} download>
                  {t(companionLabels[item.role])}
                </a>{" "}
                {t("（面の数 {count}）", { count: item.triangleCount.toLocaleString() })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {facts ? (
        <>
          <div className="metadata-grid">
            <div className="metadata-item">
              <span>{t("形式")}</span>
              <strong>{facts.format.toUpperCase()}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("ポリゴン数")}</span>
              <strong>{facts.triangleCount.toLocaleString()}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("頂点数")}</span>
              <strong>{facts.vertexCount.toLocaleString()}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("大きさ（幅×高さ×奥行き）")}</span>
              <strong>{formatDimensions(facts.dimensions)}</strong>
            </div>
            <div className="metadata-item">
              <span>{t("マテリアル / テクスチャ")}</span>
              <strong>
                {facts.materialCount} / {facts.textureCount}
              </strong>
            </div>
            <div className="metadata-item">
              <span>{t("検証")}</span>
              <strong>{facts.valid ? t("✓ 問題なし") : t("! 問題あり")}</strong>
            </div>
          </div>
          {facts.errors.length + facts.warnings.length > 0 ? (
            <ul className="model3d-facts__notes">
              {facts.errors.map((message) => (
                <li key={`e-${message}`} className="error-banner" role="alert">
                  {message}
                </li>
              ))}
              {facts.warnings.map((message) => (
                <li key={`w-${message}`}>{message}</li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p className="sidebar-copy">{t("3D の情報が記録されていません。")}</p>
      )}
    </section>
  );
}
