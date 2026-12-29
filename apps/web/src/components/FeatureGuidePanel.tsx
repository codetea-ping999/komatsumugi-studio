import { useState } from "react";
import type { StudioView } from "../hooks/useStudioView";
import { useT } from "../i18n";
import { availableFeatures, upcomingFeatures, upcomingStageLabels } from "../lib/featureGuide";
import { slideVisuals, upcomingPictures, type SlideVisual } from "../lib/featureSlides";
import type { MediaType } from "./promptFormTypes";

type FeatureGuidePanelProps = {
  onOpen: (view: StudioView, media?: MediaType) => void;
};

function Visual({ visual }: { visual: SlideVisual }) {
  const t = useT();
  if (visual.kind === "pictures") {
    return (
      <div className={`feature-slide__pictures ${visual.pictures.length === 1 ? "is-single" : ""}`}>
        {visual.pictures.map(({ src, alt }) => (
          <img key={src} src={src} alt={t(alt)} />
        ))}
      </div>
    );
  }
  if (visual.kind === "shelves") {
    return (
      <ul className="feature-slide__shelves">
        {visual.shelves.map(({ src, name, note }) => (
          <li key={name}>
            <img src={src} alt="" />
            <span>
              <strong>{t(name)}</strong>
              {t(note)}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="feature-slide__choices">
      <dl>
        {visual.rows.map(({ label, options, chosen }) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd>
              {options.map((option, index) => (
                <span key={option} className={index === chosen ? "is-chosen" : undefined}>
                  {index === chosen ? "✓ " : ""}
                  {t(option)}
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      <p>
        <strong>{t(visual.resultLabel)}</strong>
        <span lang="en">{visual.result}</span>
      </p>
    </div>
  );
}

/** New features as slides turned by hand, then what is still being built. */
export function FeatureGuidePanel({ onOpen }: FeatureGuidePanelProps) {
  const t = useT();
  const [index, setIndex] = useState(0);
  const count = availableFeatures.length;
  const feature = availableFeatures[index];
  const turn = (step: number) => setIndex((current) => (current + step + count) % count);

  return (
    <>
      <section className="section-card feature-deck" aria-labelledby="features-available-heading">
        <h2 id="features-available-heading" className="visually-hidden">
          {t("いま使えるもの")}
        </h2>
        <div className="feature-slide" id="feature-slide" aria-live="polite">
          <Visual visual={slideVisuals[feature.id]} />
          <div className="feature-slide__copy">
            <h3>
              {t(feature.name)}
              {feature.experimental ? (
                <span className="feature-stage">{t("試験機能")}</span>
              ) : null}
            </h3>
            <p>{t(feature.description)}</p>
            <ol>
              {feature.steps.map((step) => (
                <li key={step}>{t(step)}</li>
              ))}
            </ol>
            <button
              type="button"
              className="primary-button"
              onClick={() => onOpen(feature.view, feature.media)}
            >
              {t(feature.action)}
            </button>
          </div>
        </div>
        <div className="feature-deck__nav">
          <div className="feature-deck__list" role="group" aria-label={t("紹介の一覧")}>
            {availableFeatures.map((item, position) => (
              <button
                key={item.id}
                type="button"
                className="secondary-button"
                aria-pressed={position === index}
                aria-controls="feature-slide"
                onClick={() => setIndex(position)}
              >
                {t(item.name)}
              </button>
            ))}
          </div>
          <div className="feature-deck__turn">
            <span>{`${index + 1} / ${count}`}</span>
            <button type="button" className="secondary-button" onClick={() => turn(-1)}>
              {t("前へ")}
            </button>
            <button type="button" className="secondary-button" onClick={() => turn(1)}>
              {t("次へ")}
            </button>
          </div>
        </div>
      </section>

      <section className="section-card" aria-labelledby="features-upcoming-heading">
        <div className="section-card__header">
          <div>
            <h2 id="features-upcoming-heading">{t("いま作っているもの")}</h2>
            <p>
              {t("まだこの版では使えません。絵はイメージで、内容や時期は変わることがあります。リンクは GitHub の開発ページを開きます。")}
            </p>
          </div>
        </div>
        <ul className="upcoming-grid">
          {upcomingFeatures.map((item) => (
            <li key={item.id}>
              <img src={upcomingPictures[item.id]} alt="" loading="lazy" />
              <div>
                <h3>
                  {t(item.name)}
                  <span className="feature-stage">{t(upcomingStageLabels[item.stage])}</span>
                </h3>
                <p>{t(item.description)}</p>
                <p className="upcoming-grid__links">
                  {item.links.map((link) => (
                    <a
                      key={link.url}
                      href={link.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${t(item.name)}: ${t(link.label)}`}
                    >
                      {t(link.label)}
                    </a>
                  ))}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export default FeatureGuidePanel;
