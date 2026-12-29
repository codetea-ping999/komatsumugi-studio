import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { friendlyError } from "../lib/friendlyError";
import {
  formatSize,
  studioErrorText,
  type ImportPlan,
  type StudioInfo,
  type StudioTask,
  type StudioTransferClient,
  type UpdateCheck,
} from "../lib/studioTransfer";
import { MoveGuide } from "./MoveGuide";

const POLL_MS = 1000;

const stepText: Record<StudioTask["step"], string> = {
  preparing: "準備しています…",
  files: "作品のファイルをコピーしています…",
  records: "作品の記録を移しています…",
  models: "モデルをコピーしています…",
};

type StudioManagePanelProps = {
  client: StudioTransferClient;
  apiReachable: boolean | null;
  /** Read the lists again once works were added. */
  onImported: () => void;
};

type Problem = { code: string | null; message: string };
type Area = "update" | "import" | "pack";

function problemFrom(error: unknown): Problem {
  const code =
    error && typeof error === "object" && "code" in error
      ? ((error as { code: string | null }).code ?? null)
      : null;
  return { code, message: error instanceof Error ? error.message : String(error) };
}

/** Update, move and uninstall this Studio, without touching the works by accident. */
export function StudioManagePanel({ client, apiReachable, onImported }: StudioManagePanelProps) {
  const t = useT();
  const [info, setInfo] = useState<StudioInfo | null>(null);
  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [source, setSource] = useState("");
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [withSettings, setWithSettings] = useState(true);
  const [withModels, setWithModels] = useState(false);
  const [destination, setDestination] = useState("");
  const [packModels, setPackModels] = useState(false);
  const [task, setTask] = useState<StudioTask | null>(null);
  const [busy, setBusy] = useState<Area | null>(null);
  const [problem, setProblem] = useState<(Problem & { area: Area }) | null>(null);
  const importedRef = useRef(onImported);
  useEffect(() => {
    importedRef.current = onImported;
  }, [onImported]);

  useEffect(() => {
    if (!apiReachable) {
      return;
    }
    let stopped = false;
    client
      .info()
      .then((next) => {
        if (!stopped) {
          setInfo(next);
        }
      })
      .catch(() => {
        // Not the API's own computer, or an older API: the panel stays hidden.
      });
    // A copy goes on when this screen is left, so pick it up again.
    client
      .task()
      .then((current) => {
        if (!stopped && current?.status === "running") {
          setTask(current);
        }
      })
      .catch(() => {});
    return () => {
      stopped = true;
    };
  }, [apiReachable, client]);

  const running = task?.status === "running";
  useEffect(() => {
    if (!running) {
      return;
    }
    let stopped = false;
    const timer = window.setInterval(() => {
      client
        .task()
        .then((next) => {
          if (stopped) {
            return;
          }
          setTask(next);
          if (next?.kind === "import" && next.status !== "running") {
            setPlan(null);
            importedRef.current();
          }
        })
        .catch(() => {
          // A missed poll is retried on the next tick.
        });
    }, POLL_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [client, running]);

  if (!info) {
    return null;
  }

  async function run(area: Area, action: () => Promise<void>): Promise<void> {
    setBusy(area);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem({ ...problemFrom(error), area });
    } finally {
      setBusy(null);
    }
  }

  function pick(area: "import" | "pack"): void {
    void run(area, async () => {
      const path = await client.pickFolder();
      if (!path) {
        return;
      }
      if (area === "pack") {
        setDestination(path);
        return;
      }
      setSource(path);
      setPlan(null);
      setPlan(await client.inspect(path));
    });
  }

  function explain({ code, message }: Problem): string {
    const known = code ? studioErrorText[code] : undefined;
    return known ? t(known) : friendlyError(message, t);
  }

  const problemFor = (area: Area) =>
    problem?.area === area ? (
      <p className="connection-note is-error" role="alert">
        {explain(problem)}
      </p>
    ) : null;

  const locked = busy !== null || running;
  const taskFor = (kind: StudioTask["kind"]) => {
    if (task?.kind !== kind) {
      return null;
    }
    if (task.status === "running") {
      const percent = task.total > 0 ? Math.floor((task.done / task.total) * 100) : 0;
      return (
        <div className="setup-progress" role="status">
          <div className="setup-progress__label">
            <span>{t(stepText[task.step])}</span>
            <span>{percent}%</span>
          </div>
          <progress max={100} value={percent} aria-label={t("コピーの進み具合")} />
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              void client.cancel().catch(() => {});
            }}
          >
            {t("中止")}
          </button>
        </div>
      );
    }
    if (task.status === "cancelled") {
      return (
        <p className="connection-note is-info" role="status">
          {t("中止しました。途中までのコピーは消しました。元のフォルダはそのままです。")}
        </p>
      );
    }
    if (task.status === "failed") {
      return (
        <p className="connection-note is-error" role="alert">
          {explain({ code: task.error_code, message: task.message })}{" "}
          {t("元のフォルダはそのままです。")}
        </p>
      );
    }
    const { result } = task;
    return (
      <div className="connection-note is-success" role="status">
        {kind === "pack" ? (
          <>
            <p>
              {t("引っ越し用のフォルダを作りました。")} <code>{result.folder}</code>
            </p>
            <p>
              {t("取り出しの操作をしてから USB メモリを抜き、別の PC の Studio の「前の Studio・別の PC から取り込む」で、このフォルダを選んでください。API キーは入っていないので、移した先で入れ直してください。")}
            </p>
          </>
        ) : (
          <>
            <p>{t("作品 {count} 件を取り込みました。", { count: result.works_added ?? 0 })}</p>
            {result.models_added?.length ? (
              <p>{t("コピーしたモデル: {names}", { names: result.models_added.join(t("、")) })}</p>
            ) : null}
            {result.settings_applied?.length ? (
              <p>{t("引き継いだ設定は、Studio を起動し直すと使われます。")}</p>
            ) : null}
            {result.unreadable_jobs ? (
              <p>{t("読めない生成の記録 {count} 件は取り込んでいません。", { count: result.unreadable_jobs })}</p>
            ) : null}
            {result.models_failed?.length ? (
              <p>
                {t("コピーできなかったモデル: {names}。上の一覧からダウンロードできます。", {
                  names: result.models_failed.join(t("、")),
                })}
              </p>
            ) : null}
          </>
        )}
      </div>
    );
  };

  const modelBytes = plan?.models.reduce((sum, model) => sum + model.size_bytes, 0) ?? 0;

  return (
    <section className="section-card studio-manage" aria-labelledby="setup-manage-heading">
      <div className="section-card__header">
        <div>
          <p className="eyebrow">{t("管理")}</p>
          <h2 id="setup-manage-heading">{t("更新・引っ越し・アンインストール")}</h2>
          <p>
            {t("いまの版")}: <code>v{info.version}</code>
          </p>
        </div>
      </div>

      <div className="studio-manage__part">
        <h3>{t("新しい版に更新")}</h3>
        <p className="section-footnote">
          {t("新しい版は隣の新しいフォルダに入り、いまのフォルダは残ります。確認するときだけ GitHub に接続します。")}
        </p>
        <div className="connection-form__actions">
          <button
            type="button"
            className="secondary-button"
            disabled={locked}
            onClick={() => {
              void run("update", async () => setUpdate(await client.checkUpdate()));
            }}
          >
            {busy === "update" ? t("確認中...") : t("新しい版を確認")}
          </button>
        </div>
        {problemFor("update")}
        {update ? (
          <div className="connection-note is-info" role="status">
            {update.is_newer ? (
              <>
                <p>
                  {t("新しい版 v{version} があります。", { version: update.latest })}{" "}
                  <a href={update.page_url} target="_blank" rel="noreferrer">
                    {t("変更点を見る")}
                  </a>
                </p>
                {info.is_git_checkout ? (
                  <p>{t("このフォルダは git で取得したものなので、git pull で更新してください。")}</p>
                ) : (
                  <Command
                    label={t("Studio を止めてから、ターミナルで次を実行してください。作品と設定も新しいフォルダにコピーします。")}
                    command={info.update_command}
                  />
                )}
              </>
            ) : (
              <p>{t("最新の版を使っています。")}</p>
            )}
          </div>
        ) : null}
      </div>

      <div className="studio-manage__part">
        <h3>{t("前の Studio・別の PC から取り込む")}</h3>
        <p className="section-footnote">
          {t("前に使っていた Studio の作品を、この Studio にコピーします。元のフォルダは変わりません。いまある作品も上書きしません。")}
        </p>
        <div className="move-guides">
          <MoveGuide
            title="この PC にある前の版から"
            stops={[
              { icon: "folder", label: "前の Studio" },
              { icon: "computer", label: "この Studio", isHere: true },
            ]}
            steps={[
              "前の Studio を止めます。USB メモリは要りません。",
              "下の「フォルダを選ぶ…」で、creative-ai-studio-v1.1.0 のような名前のフォルダを選びます。",
              "件数を確かめて、「取り込む」を押します。",
            ]}
          />
          <MoveGuide
            title="別の PC から（USB メモリなどで運ぶ）"
            stops={[
              { icon: "computer", label: "前の PC" },
              { icon: "drive", label: "USB メモリ" },
              { icon: "computer", label: "この PC", isHere: true },
            ]}
            steps={[
              "前の PC の「別の PC へ移す」で、USB メモリに引っ越し用フォルダを作ります。この欄がなければ、先に前の PC の Studio を新しい版にします。",
              "USB メモリを、この PC に差します。",
              "下の「フォルダを選ぶ…」で、USB メモリの中の creative-ai-studio-move-… を選びます。",
              "件数を確かめて、「取り込む」を押します。",
            ]}
          />
        </div>
        <form
          className="studio-manage__path"
          onSubmit={(event) => {
            event.preventDefault();
            void run("import", async () => {
              setPlan(null);
              setPlan(await client.inspect(source.trim()));
            });
          }}
        >
          <label className="field-group field-group--full">
            <span>{t("取り込み元のフォルダ")}</span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={source}
              placeholder="/Users/me/creative-ai-studio-v1.1.0"
              disabled={locked}
              onChange={(event) => {
                setSource(event.target.value);
                setPlan(null);
              }}
            />
          </label>
          <div className="connection-form__actions">
            <button
              type="button"
              className={plan ? "secondary-button" : "primary-button"}
              disabled={locked}
              onClick={() => pick("import")}
            >
              {t("フォルダを選ぶ…")}
            </button>
            <button type="submit" className="secondary-button" disabled={locked || !source.trim()}>
              {busy === "import" ? t("確認中...") : t("中身を確認")}
            </button>
          </div>
        </form>
        {problemFor("import")}
        {plan ? (
          <div className="setup-consent" role="group" aria-label={t("取り込みの確認")}>
            <p>
              {t("作品 {works} 件（まだ無いもの {added} 件）、プロジェクト {projects} 件、物語 {stories} 件", {
                works: plan.works,
                added: plan.new_works,
                projects: plan.projects,
                stories: plan.stories,
              })}
              {" · "}
              {t("コピー {size}（空き {free}）", {
                size: formatSize(plan.copy_bytes + (withModels ? modelBytes : 0)),
                free: formatSize(plan.free_bytes),
              })}
            </p>
            {plan.unfinished_jobs > 0 ? (
              <p>{t("終わっていない生成 {count} 件は取り込みません。", { count: plan.unfinished_jobs })}</p>
            ) : null}
            {plan.unsafe_records > 0 ? (
              <p className="setup-consent__warning">
                {t("取り込めない記録 {count} 件は外します（保存先の外を指すものや、中身がそろわないもの）。", { count: plan.unsafe_records })}
              </p>
            ) : null}
            {plan.missing_files > 0 ? (
              <p className="setup-consent__warning">
                {t("{count} 件の作品は、元のファイルがすでにありません。記録だけ取り込みます。", { count: plan.missing_files })}
              </p>
            ) : null}
            {plan.settings_carried.length > 0 ? (
              <label className="setup-consent__agree">
                <input
                  type="checkbox"
                  checked={withSettings}
                  onChange={(event) => setWithSettings(event.target.checked)}
                />
                <span>
                  {t("設定も引き継ぐ")}: <code>{plan.settings_carried.join(", ")}</code>
                </span>
              </label>
            ) : null}
            {plan.settings_kept.length > 0 ? (
              <p>
                {t("この Studio の値を残す設定")}: <code>{plan.settings_kept.join(", ")}</code>
              </p>
            ) : null}
            {plan.settings_skipped.length > 0 ? (
              <p>
                {t("引き継がない設定（必要なら .env に書いてください）")}: <code>{plan.settings_skipped.join(", ")}</code>
              </p>
            ) : null}
            {plan.models.length > 0 ? (
              <label className="setup-consent__agree">
                <input
                  type="checkbox"
                  checked={withModels}
                  onChange={(event) => setWithModels(event.target.checked)}
                />
                <span>
                  {t("モデルもコピーする")}: {plan.models.map((model) => model.display_name).join(t("、"))}（
                  {formatSize(modelBytes)}）
                </span>
              </label>
            ) : null}
            <div className="setup-install__actions">
              <button
                type="button"
                className="primary-button"
                disabled={locked}
                onClick={() => {
                  void run("import", async () => {
                    setTask(
                      await client.startImport(plan.folder, {
                        settings: withSettings,
                        models: withModels,
                      }),
                    );
                  });
                }}
              >
                {t("取り込む")}
              </button>
              <button type="button" className="secondary-button" disabled={locked} onClick={() => setPlan(null)}>
                {t("やめる")}
              </button>
            </div>
          </div>
        ) : null}
        {taskFor("import")}
      </div>

      <div className="studio-manage__part">
        <h3>{t("別の PC へ移す")}</h3>
        <p className="section-footnote">
          {t("作品・プロジェクト・物語・設定を 1 つのフォルダにまとめて、USB メモリや外付けディスクで運びます。この PC の作品は、そのまま残ります。")}
        </p>
        <MoveGuide
          stops={[
            { icon: "computer", label: "この PC", isHere: true },
            { icon: "drive", label: "USB メモリ" },
            { icon: "computer", label: "別の PC" },
          ]}
          steps={[
            "USB メモリか外付けディスクを、この PC に差します。",
            "下の「場所を選ぶ…」で USB メモリを選び、「引っ越し用フォルダを作る」を押します。",
            "できたら、取り出しの操作をしてから USB メモリを抜きます。",
            "別の PC にも Studio を入れて USB メモリを差し、その「準備」画面の「前の Studio・別の PC から取り込む」で取り込みます。",
          ]}
        />
        <form
          className="studio-manage__path"
          onSubmit={(event) => {
            event.preventDefault();
            void run("pack", async () => {
              setTask(await client.startPack(destination.trim(), packModels));
            });
          }}
        >
          <label className="field-group field-group--full">
            <span>{t("保存する場所")}</span>
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={destination}
              placeholder="/Volumes/USB"
              disabled={locked}
              onChange={(event) => setDestination(event.target.value)}
            />
          </label>
          <label className="setup-consent__agree">
            <input
              type="checkbox"
              checked={packModels}
              disabled={locked}
              onChange={(event) => setPackModels(event.target.checked)}
            />
            <span>{t("モデルも入れる（数 GB〜数十 GB）")}</span>
          </label>
          <div className="connection-form__actions">
            <button
              type="button"
              className={destination.trim() ? "secondary-button" : "primary-button"}
              disabled={locked}
              onClick={() => pick("pack")}
            >
              {t("場所を選ぶ…")}
            </button>
            <button
              type="submit"
              className={destination.trim() ? "primary-button" : "secondary-button"}
              disabled={locked || !destination.trim()}
            >
              {t("引っ越し用フォルダを作る")}
            </button>
          </div>
        </form>
        {problemFor("pack")}
        {taskFor("pack")}
      </div>

      <div className="studio-manage__part">
        <h3>{t("アンインストール")}</h3>
        {info.is_git_checkout ? (
          <p className="section-footnote">
            {t("このフォルダは git で取得したものなので、自動では消しません。中身を確かめて、フォルダを手で削除してください。")}
          </p>
        ) : (
          <>
            <p className="section-footnote">
              {t("作品と設定は隣のフォルダに残し、Studio 本体とモデルを消します。消す前に内容を表示して確認します。モデルも残すには --keep-models、作品も消すには --delete-works を後ろに付けます。")}
            </p>
            <Command
              label={t("Studio を止めてから、ターミナルで次を実行してください。")}
              command={info.uninstall_command}
            />
          </>
        )}
      </div>
    </section>
  );
}

function Command({ label, command }: { label: string; command: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="studio-manage__command">
      <p>{label}</p>
      <code>{command}</code>
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          navigator.clipboard?.writeText(command).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? t("コピーしました") : t("コマンドをコピー")}
      </button>
    </div>
  );
}
