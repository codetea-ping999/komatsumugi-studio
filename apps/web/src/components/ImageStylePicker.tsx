import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { friendlyError } from "../lib/friendlyError";
import {
  builtInImageStyles,
  deleteImageStyle,
  fetchImageStyles,
  saveImageStyle,
  type ImageStyle,
} from "../lib/imageStyles";
import type { PromptFormState } from "./promptFormTypes";

type ImageStylePickerProps = {
  /** The form as it stands: a copy keeps the size, model and steps chosen there. */
  draft: PromptFormState;
  activeId: string | null;
  disabled: boolean;
  /** `known` is every style on screen, so that the last one's words can be taken off. */
  onApply: (style: ImageStyle, known: readonly ImageStyle[]) => void;
};

type Editing = { style: ImageStyle; from: string };

/** Pick a look by picture, copy it, and keep the copy as your own. */
export function ImageStylePicker({ draft, activeId, disabled, onApply }: ImageStylePickerProps) {
  const t = useT();
  const [own, setOwn] = useState<ImageStyle[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState("");
  const isMounted = useRef(true);

  const load = () =>
    fetchImageStyles().then(
      (styles) => {
        if (!isMounted.current) return;
        setOwn(styles);
        setLoadFailed(false);
      },
      () => {
        if (isMounted.current) setLoadFailed(true);
      },
    );

  useEffect(() => {
    isMounted.current = true;
    void load();
    return () => {
      isMounted.current = false;
    };
  }, []);

  const styles = [...builtInImageStyles, ...own];
  const active = styles.find((style) => style.id === activeId);
  const nameOf = (style: ImageStyle) => (style.entryId ? style.name : t(style.name));
  const isBusy = disabled || isWorking;

  const run = async (work: () => Promise<void>) => {
    setIsWorking(true);
    setError("");
    try {
      await work();
    } catch (caught) {
      if (isMounted.current) {
        setError(friendlyError(caught instanceof Error ? caught.message : String(caught), t));
      }
    } finally {
      if (isMounted.current) setIsWorking(false);
    }
  };

  const copy = (base: ImageStyle) => {
    const number = (value: string, fallback: number) =>
      value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : fallback;
    setError("");
    setEditing({
      from: nameOf(base),
      style: {
        ...base,
        entryId: undefined,
        name: t("{name}のコピー", { name: nameOf(base) }),
        negativePrompt: draft.negativePrompt,
        modelId: draft.modelId || base.modelId,
        width: number(draft.width, base.width),
        height: number(draft.height, base.height),
        steps: number(draft.steps, base.steps),
        guidanceScale: number(draft.guidanceScale, base.guidanceScale),
      },
    });
  };

  const save = (style: ImageStyle) =>
    run(async () => {
      const saved = await saveImageStyle(style);
      if (!isMounted.current) return;
      const next = style.entryId
        ? own.map((item) => (item.id === saved.id ? saved : item))
        : [...own, saved];
      setOwn(next);
      setEditing(null);
      // `styles` still holds the words before the edit, which are what the prompt ends with.
      onApply(saved, [...styles, saved]);
    });

  const remove = (style: ImageStyle) => {
    if (
      !window.confirm(
        t("作風「{name}」を削除しますか？ 元に戻せません。作った画像は残ります。", {
          name: style.name,
        }),
      )
    ) {
      return;
    }
    void run(async () => {
      await deleteImageStyle(style.entryId!);
      if (isMounted.current) setOwn((current) => current.filter((item) => item.id !== style.id));
    });
  };

  const renderEditor = ({ style, from }: Editing) => {
    const update = (patch: Partial<ImageStyle>) =>
      setEditing({ from, style: { ...style, ...patch } });
    return (
      <div
        className="style-picker__editor"
        role="group"
        aria-label={t("作風の編集")}
        onKeyDown={(event) => {
          // These fields sit inside the generate form; plain Enter must not start a job.
          if (
            event.key === "Enter" &&
            !event.metaKey &&
            !event.ctrlKey &&
            event.target instanceof HTMLInputElement
          ) {
            event.preventDefault();
          }
        }}
      >
        <strong>
          {style.entryId
            ? t("「{name}」を直す", { name: from })
            : t("「{name}」から新しい作風を作る", { name: from })}
        </strong>
        <label className="field-group">
          <span>{t("作風の名前")}</span>
          <input
            type="text"
            maxLength={40}
            value={style.name}
            disabled={isBusy}
            onChange={(event) => update({ name: event.target.value })}
          />
        </label>
        <label className="field-group">
          <span>{t("いつも足す言葉（英語がおすすめ）")}</span>
          <textarea
            rows={3}
            value={style.promptAdditions}
            disabled={isBusy}
            onChange={(event) => update({ promptAdditions: event.target.value })}
          />
        </label>
        <p className="field-help">
          {t("避けたい要素、縦横比、モデル、ステップ数も一緒に保存します（{width}×{height}、{model}）。", {
            width: style.width,
            height: style.height,
            model: style.modelId || "-",
          })}
        </p>
        <div className="preset-row">
          <button
            type="button"
            className="secondary-button"
            disabled={isBusy || !style.name.trim() || !style.promptAdditions.trim()}
            onClick={() => void save(style)}
          >
            {isWorking ? t("保存中...") : t("この作風を保存")}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={isWorking}
            onClick={() => setEditing(null)}
          >
            {t("やめる")}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section className="form-section style-picker">
      <div className="form-section__header">
        <h3>{t("作風")}</h3>
        {active && !editing ? (
          <div className="preset-row">
            <button
              type="button"
              className="secondary-button secondary-button--chip"
              disabled={isBusy}
              onClick={() => copy(active)}
            >
              {t("複製して変える")}
            </button>
            {active.entryId ? (
              <>
                <button
                  type="button"
                  className="secondary-button secondary-button--chip"
                  disabled={isBusy}
                  onClick={() => setEditing({ from: active.name, style: active })}
                >
                  {t("作風を直す")}
                </button>
                <button
                  type="button"
                  className="secondary-button secondary-button--chip"
                  disabled={isBusy}
                  onClick={() => remove(active)}
                >
                  {t("作風を削除")}
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="picture-choices" role="group" aria-label={t("作風")}>
        {styles.map((style) => (
          <button
            key={style.id}
            type="button"
            className="picture-choice"
            aria-pressed={style.id === activeId}
            title={style.intent || undefined}
            disabled={isBusy || editing !== null}
            onClick={() => onApply(style, styles)}
          >
            {style.picture ? (
              <img src={style.picture} alt="" />
            ) : (
              <span className="picture-choice__blank" aria-hidden="true" />
            )}
            <span className="picture-choice__name">{nameOf(style)}</span>
          </button>
        ))}
      </div>
      {editing ? (
        renderEditor(editing)
      ) : active ? null : (
        <p className="field-help">
          {t("絵を押すと、その作風の言葉と設定が入ります。選んだ後に複製して、自分の作風にできます。絵は見本です。")}
        </p>
      )}
      {loadFailed ? (
        <p className="field-help" role="status">
          {t("保存した作風を読み込めませんでした。")}{" "}
          <button type="button" className="secondary-button secondary-button--chip" onClick={() => void load()}>
            {t("もう一度読み込む")}
          </button>
        </p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
