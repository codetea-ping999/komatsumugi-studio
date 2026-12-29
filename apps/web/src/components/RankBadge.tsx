import { limitBreaks, type CreatorRank } from "../lib/creatorRank";
import { useT } from "../i18n";

/** Creator level and title earned by finished generations. */
export function RankBadge({ rank }: { rank: CreatorRank | null }) {
  const t = useT();
  if (rank === null) {
    return null;
  }
  const { trial, nextTitle } = rank;
  const percent = Math.floor(rank.progress * 100);
  return (
    <div className={`rank-badge ${trial ? "is-capped" : ""}`}>
      <div className="rank-badge__head">
        <span className="rank-badge__level">
          Lv {rank.level}
          <span className="rank-badge__cap"> / {rank.cap}</span>
        </span>
        <strong className="rank-badge__title" title={t(rank.title)}>
          {t(rank.title)}
        </strong>
      </div>
      <div
        className="rank-badge__bar"
        role="progressbar"
        aria-label={trial ? t("上限解放の条件") : t("次のレベルまで")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <p className="rank-badge__next">
        {trial
          ? t("上限解放まで: {kinds} 種類の作品を {works} 本ずつ（{done}/{kinds} 種類）", trial)
          : rank.remaining === 0
            ? t("最高レベルに到達しました")
            : t("次のレベルまであと {count} 本", { count: rank.remaining })}
        {trial && rank.bankedLevel > rank.level ? (
          <span className="rank-badge__banked">
            {t("解放すると Lv {level} へ", { level: rank.bankedLevel })}
          </span>
        ) : null}
      </p>
      <details className="rank-badge__details">
        <summary>{t("レベルと上限解放")}</summary>
        <p>
          {nextTitle === null
            ? t("すべての称号を手に入れました")
            : nextTitle.level === undefined
              ? t("次の称号まであと {count} 本", { count: nextTitle.remaining })
              : t("次の称号は Lv {level}", { level: nextTitle.level })}
        </p>
        <ul>
          {limitBreaks.map((gate, index) => (
            <li key={gate.cap}>
              {t("Lv {cap}: {kinds} 種類を {works} 本ずつ", gate)}
              {index < rank.breaks ? <strong> {t("解放済み")}</strong> : null}
            </li>
          ))}
        </ul>
        <p>{t("種類は、画像・音楽と声・動画・物語・3D です。")}</p>
      </details>
    </div>
  );
}
