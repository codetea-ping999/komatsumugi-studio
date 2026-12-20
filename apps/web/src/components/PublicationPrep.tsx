import { useState, type FormEvent } from "react";

import { useT } from "../i18n";
import { requestJson } from "../studioClient";

type Package = {
  package_directory: string;
  image_file: string;
  caption_file: string;
};

export function PublicationPrep({ assetId }: { assetId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [caption, setCaption] = useState("");
  const [general, setGeneral] = useState(false);
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Package>();
  const [error, setError] = useState(false);

  async function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!general || !rights || busy) return;
    setBusy(true);
    setSaved(undefined);
    setError(false);
    try {
      const payload = await requestJson<Package>(`/gallery/${encodeURIComponent(assetId)}/publish-package`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caption,
          confirms_general_audience: true,
          confirms_publication_rights: true,
        }),
      });
      setSaved(payload);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="form-section" aria-label={t("投稿の準備")}>
      <button type="button" className="secondary-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        {t("投稿の準備")}
      </button>
      {open && (
        <form onSubmit={prepare}>
          <p className="section-footnote">
            {t("表示中の画像から、生成設定を含まないPNGと投稿文を端末に保存します。自動で投稿・送信はしません。")}
          </p>
          <label className="field-group field-group--full">
            <span>{t("投稿文（任意）")}</span>
            <textarea maxLength={4000} rows={4} value={caption} onChange={event => setCaption(event.target.value)} disabled={busy} />
          </label>
          <p>
            <label>
              <input type="checkbox" checked={general} onChange={event => setGeneral(event.target.checked)} disabled={busy} />
              {t("画像を見直し、全年齢向けとして公開できることを確認しました。")}
            </label>
          </p>
          <p>
            <label>
              <input type="checkbox" checked={rights} onChange={event => setRights(event.target.checked)} disabled={busy} />
              {t("素材・モデルの利用条件と、公開に必要な権利・許可を確認しました。")}
            </label>
          </p>
          <button type="submit" className="secondary-button" disabled={!general || !rights || busy}>
            {t("PNGと投稿文を端末に保存")}
          </button>
          {busy && <p role="status">{t("保存中…")}</p>}
          {error && <p role="alert">{t("投稿用ファイルを保存できませんでした。画像の公開区分や保存先を確認してください。")}</p>}
          {saved && (
            <p role="status">
              {t("保存先")} <code>{saved.package_directory}</code> ({saved.image_file}, {saved.caption_file})
            </p>
          )}
        </form>
      )}
    </section>
  );
}
