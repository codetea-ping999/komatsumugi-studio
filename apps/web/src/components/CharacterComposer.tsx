import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import {
  buildCharacterPrompt,
  deleteCharacter,
  easyChoices,
  fetchCharacters,
  fillPicks,
  mergeNegative,
  readAdded,
  removeNegative,
  saveCharacter,
  storeAdded,
  USUAL_OUTFIT,
  type Added,
  type Character,
  type EasyPicks,
} from "../lib/characters";
import { friendlyError } from "../lib/friendlyError";
import type { LoraOption, PromptFormState } from "./promptFormTypes";

type Applied = Pick<PromptFormState, "prompt" | "negativePrompt" | "loraPath" | "loraScale">;

type CharacterComposerProps = {
  draft: PromptFormState;
  loraOptions: LoraOption[];
  loraFits: (option: LoraOption) => boolean;
  disabled: boolean;
  onApply: (patch: Applied) => void;
  /** Open and load at once, for the screen that starts from the choices. */
  defaultOpen?: boolean;
};

type Editing = { id?: string; name: string; look: string; outfit: string; loraPath: string };

const DEFAULT_LORA_SCALE = 0.75;
const emptyCharacter: Editing = { name: "", look: "", outfit: "", loraPath: "" };

/** Pick a registered character and a few looks; the result lands in the ordinary prompt fields. */
export function CharacterComposer({
  draft,
  loraOptions,
  loraFits,
  disabled,
  onApply,
  defaultOpen = false,
}: CharacterComposerProps) {
  const t = useT();
  const [isOpen, setIsOpen] = useState(defaultOpen);
  /** null until the list has loaded. */
  const [characters, setCharacters] = useState<Character[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [picks, setPicks] = useState<EasyPicks>({});
  const [note, setNote] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  const [error, setError] = useState("");
  const [change, setChange] = useState<{
    before: Applied;
    addedBefore: Added;
    after: Applied;
  } | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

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

  const load = () =>
    run(async () => {
      const items = await fetchCharacters();
      if (isMounted.current) setCharacters(items);
    });

  useEffect(() => {
    if (defaultOpen) void load();
    // Once, on mount; later opens load from onToggle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const character = characters?.find((item) => item.id === selectedId);
  const characterLora = character?.lora?.path
    ? loraOptions.find((option) => option.path === character.lora?.path)
    : undefined;
  const usableLora = characterLora && loraFits(characterLora) ? characterLora : undefined;
  const subject = draft.imageBriefSubject.trim();
  const isBusy = disabled || isWorking;
  const isApplied =
    change !== null &&
    (Object.keys(change.after) as Array<keyof Applied>).every(
      (key) => change.after[key] === draft[key],
    );

  const apply = (nextPicks: EasyPicks) => {
    setPicks(nextPicks);
    const { prompt, negativePrompt, loraPath, loraScale } = draft;
    // The model may have changed since the user's own LoRA was taken off.
    const restorable = (path: string) =>
      loraOptions.some((option) => option.path === path && !loraFits(option)) ? "" : path;
    // Start from what the user chose: take the last character's words and LoRA off first.
    const added = readAdded();
    const ownNegative = removeNegative(negativePrompt, added.negative);
    const own =
      added.lora && added.lora.path === loraPath
        ? { path: restorable(added.lora.previousPath), scale: added.lora.previousScale }
        : { path: loraPath, scale: loraScale };
    const nextNegative = mergeNegative(ownNegative, character?.negative_fragment ?? "");
    const after: Applied = {
      prompt: buildCharacterPrompt(character, subject, nextPicks, note),
      negativePrompt: nextNegative,
      // No usable LoRA for the character: draw without one. No character: the user's own stays.
      loraPath: character ? (usableLora?.path ?? "") : own.path,
      loraScale: usableLora ? String(character?.lora?.scale ?? DEFAULT_LORA_SCALE) : own.scale,
    };
    storeAdded({
      negative: nextNegative === ownNegative ? "" : (character?.negative_fragment ?? ""),
      // Also for a character without one, which took the user's own LoRA off.
      lora: character
        ? { path: after.loraPath, previousPath: own.path, previousScale: own.scale }
        : null,
    });
    const isRepeat = isApplied && change !== null;
    setChange({
      before: isRepeat ? change.before : { prompt, negativePrompt, loraPath, loraScale },
      addedBefore: isRepeat ? change.addedBefore : added,
      after,
    });
    onApply(after);
  };

  const save = () =>
    run(async () => {
      if (!editing) return;
      const current = characters?.find((item) => item.id === editing.id);
      const attributes = { ...current?.attributes };
      if (editing.outfit.trim()) attributes.outfit = editing.outfit.trim();
      else delete attributes.outfit;
      const saved = await saveCharacter(
        {
          name: editing.name.trim(),
          prompt_fragment: editing.look.trim(),
          attributes,
          lora: editing.loraPath
            ? { scale: DEFAULT_LORA_SCALE, ...current?.lora, path: editing.loraPath }
            : null,
        },
        editing.id,
      );
      if (!isMounted.current) return;
      setCharacters((list) =>
        editing.id
          ? (list ?? []).map((item) => (item.id === saved.id ? saved : item))
          : [...(list ?? []), saved],
      );
      setSelectedId(saved.id);
      setEditing(null);
    });

  const remove = (target: Character) => {
    if (
      !window.confirm(
        t("「{name}」の登録を削除しますか？ 元に戻せません。作った画像は残ります。", {
          name: target.name,
        }),
      )
    ) {
      return;
    }
    void run(async () => {
      await deleteCharacter(target.id);
      if (!isMounted.current) return;
      setCharacters((list) => (list ?? []).filter((item) => item.id !== target.id));
      setSelectedId("");
      setEditing(null);
    });
  };

  const renderEditor = (values: Editing) => {
    const update = (patch: Partial<Editing>) => setEditing({ ...values, ...patch });
    const isLoraListed = loraOptions.some((option) => option.path === values.loraPath);
    return (
      <div className="character-composer__editor" role="group" aria-label={t("キャラクターの登録")}>
        <div className="field-grid field-grid--balanced">
          <label className="field-group">
            <span>{t("名前")}</span>
            <input
              type="text"
              value={values.name}
              disabled={isBusy}
              onChange={(event) => update({ name: event.target.value })}
            />
          </label>
          <label className="field-group">
            <span>{t("いつもの衣装（任意）")}</span>
            <input
              type="text"
              value={values.outfit}
              placeholder={t("例：navy coat, red scarf")}
              disabled={isBusy}
              onChange={(event) => update({ outfit: event.target.value })}
            />
          </label>
          <label className="field-group field-group--full">
            <span>{t("見た目（英語がおすすめ）")}</span>
            <textarea
              rows={2}
              value={values.look}
              placeholder={t("例：young woman, short silver hair, blue eyes")}
              disabled={isBusy}
              onChange={(event) => update({ look: event.target.value })}
            />
          </label>
          {loraOptions.length > 0 || values.loraPath ? (
            <label className="field-group field-group--full">
              <span>{t("専用の LoRA（任意）")}</span>
              <select
                value={values.loraPath}
                disabled={isBusy}
                onChange={(event) => update({ loraPath: event.target.value })}
              >
                <option value="">{t("使わない")}</option>
                {values.loraPath && !isLoraListed ? (
                  <option value={values.loraPath}>{t("登録済みの LoRA（見つかりません）")}</option>
                ) : null}
                {loraOptions.map((option) => (
                  <option key={option.id} value={option.path}>
                    {option.displayName}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
        <div className="preset-row">
          <button
            type="button"
            className="secondary-button"
            disabled={isBusy || !values.name.trim() || !values.look.trim()}
            onClick={() => void save()}
          >
            {isWorking ? t("保存中...") : t("登録を保存")}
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

  const renderCharacters = () => {
    if (characters === null) {
      return isWorking ? (
        <p role="status">{t("キャラクターを読み込んでいます...")}</p>
      ) : (
        <button type="button" className="secondary-button" disabled={disabled} onClick={() => void load()}>
          {t("もう一度読み込む")}
        </button>
      );
    }
    return (
      <>
        <div className="preset-row" role="group" aria-label={t("キャラクター")}>
          {characters.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`secondary-button ${item.id === selectedId ? "is-selected" : ""}`}
              aria-pressed={item.id === selectedId}
              disabled={isBusy || editing !== null}
              onClick={() => setSelectedId(item.id === selectedId ? "" : item.id)}
            >
              {item.name}
            </button>
          ))}
        </div>
        {characters.length === 0 && !editing ? (
          <p className="field-help">
            {t("まだ登録がありません。登録しなくても、下の「主役・内容」を使って作れます。")}
          </p>
        ) : null}
        {editing ? (
          renderEditor(editing)
        ) : (
          <div className="preset-row">
            <button
              type="button"
              className="secondary-button"
              disabled={isBusy}
              onClick={() => setEditing(emptyCharacter)}
            >
              {t("キャラクターを登録")}
            </button>
            {character ? (
              <>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={isBusy}
                  onClick={() =>
                    setEditing({
                      id: character.id,
                      name: character.name,
                      look: character.prompt_fragment,
                      outfit: character.attributes.outfit ?? "",
                      loraPath: character.lora?.path ?? "",
                    })
                  }
                >
                  {t("登録を編集")}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={isBusy}
                  onClick={() => remove(character)}
                >
                  {t("登録を削除")}
                </button>
              </>
            ) : null}
          </div>
        )}
        {character?.lora?.path && !usableLora ? (
          <p className="field-help" role="note">
            {characterLora
              ? t("専用の LoRA は選択中のモデルに合わないため、付けずに反映します。")
              : t("専用の LoRA が見つからないため、付けずに反映します。")}
          </p>
        ) : null}
      </>
    );
  };

  const canApply = !isBusy && editing === null && Boolean(character || subject);

  return (
    <details
      className="form-section character-composer"
      open={isOpen}
      onToggle={(event) => {
        const nextOpen = event.currentTarget.open;
        setIsOpen(nextOpen);
        if (nextOpen && characters === null && !isWorking) void load();
      }}
    >
      <summary>
        <strong>{t("かんたん創作")}</strong>
        <span>{t("キャラクターと画風・衣装・表情・構図・背景を選んで、プロンプトを作ります。")}</span>
      </summary>
      {isOpen ? (
        <div
          className="character-composer__body"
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
          {renderCharacters()}
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
          {easyChoices.map(({ id, label, options }) => (
            <div className="character-composer__choice" key={id}>
              <span aria-hidden="true">{t(label)}</span>
              <div className="preset-row" role="group" aria-label={t(label)}>
                {[["おまかせ", ""] as const, ...options]
                  .filter(([, value]) => value !== USUAL_OUTFIT || character?.attributes.outfit)
                  .map(([name, value]) => {
                    const isSelected = (picks[id] ?? "") === value;
                    return (
                      <button
                        key={name}
                        type="button"
                        className={`secondary-button ${isSelected ? "is-selected" : ""}`}
                        aria-pressed={isSelected}
                        disabled={isBusy}
                        onClick={() => setPicks({ ...picks, [id]: value })}
                      >
                        {t(name)}
                      </button>
                    );
                  })}
              </div>
            </div>
          ))}
          <label className="field-group">
            <span>{t("ひとこと追加（任意）")}</span>
            <input
              type="text"
              value={note}
              placeholder={t("例：holding a book")}
              disabled={isBusy}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {!character && !subject ? (
            <p className="field-help">
              {t("キャラクターを選ぶか、下の「主役・内容」を入力すると反映できます。")}
            </p>
          ) : null}
          <div className="preset-row">
            <button
              type="button"
              className="secondary-button"
              disabled={!canApply}
              onClick={() => apply(picks)}
            >
              {t("選んだ内容を反映")}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={!canApply}
              onClick={() => apply(fillPicks(picks, character))}
            >
              {t("残りをおまかせで反映")}
            </button>
            {isApplied ? (
              <button
                type="button"
                className="secondary-button"
                disabled={isBusy}
                onClick={() => {
                  onApply(change.before);
                  storeAdded(change.addedBefore);
                  setChange(null);
                }}
              >
                {t("反映前に戻す")}
              </button>
            ) : null}
          </div>
          <p role="status" className="field-help">
            {isApplied ? t("下のプロンプトに反映しました。「生成する」で作れます。") : ""}
          </p>
        </div>
      ) : null}
    </details>
  );
}
