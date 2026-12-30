import { Fragment } from "react";
import { useT } from "../i18n";

export type MoveStop = { icon: "computer" | "drive" | "folder"; label: string; isHere?: boolean };

const shapes = {
  computer: (
    <>
      <rect x="9" y="7" width="38" height="25" rx="3" />
      <path d="M4 38h48l-3 4H7z" />
    </>
  ),
  drive: (
    <>
      <rect x="20" y="4" width="16" height="11" rx="1.5" />
      <path d="M25 8.5v2M31 8.5v2" />
      <rect x="15" y="15" width="26" height="28" rx="4" />
    </>
  ),
  folder: <path d="M7 12a3 3 0 0 1 3-3h12l5 6h19a3 3 0 0 1 3 3v20a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3z" />,
};

type MoveGuideProps = {
  title?: string;
  /** Where the works travel, from left to right. */
  stops: MoveStop[];
  steps: string[];
};

/** A small picture of where the works go, with the same thing in numbered steps. */
export function MoveGuide({ title, stops, steps }: MoveGuideProps) {
  const t = useT();
  const name = (stop: MoveStop) =>
    stop.isHere ? `${t(stop.label)} (${t("いまここ")})` : t(stop.label);
  return (
    <div className="move-guide">
      {title ? <h4>{t(title)}</h4> : null}
      <div className="move-guide__picture" role="img" aria-label={stops.map(name).join(" → ")}>
        {stops.map((stop, index) => (
          <Fragment key={stop.label}>
            {index > 0 ? (
              <svg className="move-guide__arrow" viewBox="0 0 32 48">
                <path d="M3 24h25M20 16l8 8-8 8" />
              </svg>
            ) : null}
            <span className={`move-guide__stop ${stop.isHere ? "is-here" : ""}`}>
              <svg viewBox="0 0 56 48">{shapes[stop.icon]}</svg>
              <span>{t(stop.label)}</span>
              {stop.isHere ? <small>{t("いまここ")}</small> : null}
            </span>
          </Fragment>
        ))}
      </div>
      <ol>
        {steps.map((step) => (
          <li key={step}>{t(step)}</li>
        ))}
      </ol>
    </div>
  );
}
