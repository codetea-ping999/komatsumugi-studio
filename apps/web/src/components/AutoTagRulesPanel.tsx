import { useEffect, useRef, useState } from "react";
import { useBackdropClose } from "../hooks/useBackdropClose";
import { useT } from "../i18n";
import {
  applyAutoTagRules, getAutoTagRules, putAutoTagRules,
  type AutoTagRule, type AutoTagApplyResponse,
} from "../lib/galleryApi";
import "./GalleryBrowser.css";

const fields = ["media_type", "model_id", "project_id", "prompt_contains"] as const;

function emptyRule(index: number): AutoTagRule {
  return {
    id: `rule_${Date.now().toString(36)}_${index}`,
    name: "",
    enabled: true,
    field: "media_type",
    match: "",
    tag_template: "media:{value}",
  };
}

export function AutoTagRulesPanel({ media, projectId, refresh }: {
  media: string;
  projectId: string;
  refresh: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const [rules, setRules] = useState<AutoTagRule[]>([]);
  const [preview, setPreview] = useState<AutoTagApplyResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const backdrop = useBackdropClose(() => { if (!busy) dialog.current?.close(); });
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    return () => { if (node?.open) node.close(); };
  }, []);

  async function open() {
    setError("");
    setPreview(null);
    try {
      setRules((await getAutoTagRules()).rules);
      dialog.current?.showModal();
    } catch {
      setError(t("ルールを読み込めませんでした。"));
      dialog.current?.showModal();
    }
  }

  function change(index: number, patch: Partial<AutoTagRule>) {
    setRules(current => current.map((rule, i) => i === index ? { ...rule, ...patch } : rule));
    setPreview(null);
  }

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setRules((await putAutoTagRules(rules)).rules);
    } catch {
      setError(t("ルールを保存できませんでした。IDの重複と入力内容を確認してください。"));
    } finally {
      setBusy(false);
    }
  }

  async function apply(dryRun: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await applyAutoTagRules({
        dry_run: dryRun,
        media_type: media,
        ...(projectId ? { project_id: projectId } : {}),
        ...(dryRun ? {} : {}),
      });
      setPreview(result);
      if (!dryRun) refresh();
    } catch {
      setError(t("ルールを適用できませんでした。"));
    } finally {
      setBusy(false);
    }
  }

  const added = Object.entries(preview?.added_tag_counts ?? {});

  return <>
    <button type="button" className="secondary-button" aria-haspopup="dialog" onClick={() => void open()}>
      {t("自動タグのルール")} <strong>{rules.length}</strong>
    </button>
    <dialog ref={dialog} className="gallery-editor gallery-editor--wide" aria-labelledby="autotag-heading"
      onCancel={event => busy ? event.preventDefault() : dialog.current?.close()} {...backdrop}>
      <form onSubmit={event => event.preventDefault()}>
        <div className="gallery-actions">
          <h2 id="autotag-heading">{t("自動タグのルール")}</h2>
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => dialog.current?.close()}>{t("閉じる")}</button>
        </div>
        <p className="section-footnote">
          {t("決定的なルールのみ対応。既存の手動タグは削除せず、追加だけ行います。")}
        </p>
        <div className="gallery-rule-list">
          {rules.map((rule, index) => <div className="gallery-rule" key={rule.id}>
            <label className="gallery-rule-head">
              <input type="checkbox" checked={rule.enabled} disabled={busy}
                onChange={event => change(index, { enabled: event.target.checked })} />
              <input autoComplete="off" maxLength={80} value={rule.name} disabled={busy}
                aria-label={t("ルール名")} onChange={event => change(index, { name: event.target.value })} />
              <button type="button" className="secondary-button secondary-button--chip danger" disabled={busy}
                onClick={() => setRules(current => current.filter((_, i) => i !== index))}>{t("削除")}</button>
            </label>
            <div className="gallery-rule-fields">
              <label className="field-group"><span>{t("条件")}</span>
                <select value={rule.field} disabled={busy}
                  onChange={event => change(index, { field: event.target.value as AutoTagRule["field"] })}>
                  {fields.map(field => <option key={field} value={field}>{t(field)}</option>)}
                </select>
              </label>
              <label className="field-group"><span>{t("一致する値")}</span>
                <input autoComplete="off" maxLength={200} value={rule.match} disabled={busy}
                  placeholder={t("空欄なら全件")} onChange={event => change(index, { match: event.target.value })} />
              </label>
              <label className="field-group"><span>{t("付与するタグ")}</span>
                <input autoComplete="off" maxLength={80} value={rule.tag_template} disabled={busy}
                  onChange={event => change(index, { tag_template: event.target.value })} />
              </label>
            </div>
          </div>)}
          {!rules.length && <p className="gallery-hint">{t("ルールはまだありません。")}</p>}
        </div>
        <div className="gallery-actions">
          <button type="button" className="secondary-button" disabled={busy}
            onClick={() => setRules(current => [...current, emptyRule(current.length)])}>{t("ルールを追加")}</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void save()}>
            {busy ? t("保存中…") : t("ルールを保存")}
          </button>
        </div>
        <div className="gallery-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => void apply(true)}>
            {t("影響をプレビュー")}</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void apply(false)}>
            {t("今の条件にルールを適用")}</button>
        </div>
        {preview && <p className="gallery-preview" role="status">
          {t("対象 {matched} 件 / 更新 {updated} 件", {
            matched: preview.matched_count, updated: preview.updated_count,
          })}
          {added.length > 0 && ` — ${added.map(([tag, count]) => `${tag}: ${count}`).join(", ")}`}
        </p>}
        {error && <p role="alert">{error}</p>}
      </form>
    </dialog>
  </>;
}
