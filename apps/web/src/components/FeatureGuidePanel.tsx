import type { StudioView } from "../hooks/useStudioView";
import { useT } from "../i18n";
import { availableFeatures, upcomingFeatures, upcomingStageLabels } from "../lib/featureGuide";
import type { MediaType } from "./promptFormTypes";

type FeatureGuidePanelProps = {
  onOpen: (view: StudioView, media?: MediaType) => void;
};

/** New features with a way to open each one, then what is still being built. */
export function FeatureGuidePanel({ onOpen }: FeatureGuidePanelProps) {
  const t = useT();
  return (
    <>
      <section className="section-card" aria-labelledby="features-available-heading">
        <div className="section-card__header">
          <div>
            <p className="eyebrow">{t("新機能")}</p>
            <h2 id="features-available-heading">{t("いま使えるもの")}</h2>
          </div>
        </div>
        <ul className="feature-list">
          {availableFeatures.map((feature) => (
            <li key={feature.id} className="feature-row">
              <div className="feature-row__copy">
                <h3>
                  {t(feature.name)}
                  {feature.experimental ? (
                    <span className="feature-stage">{t("試験機能")}</span>
                  ) : null}
                </h3>
                <p>{t(feature.description)}</p>
              </div>
              <div className="feature-row__actions">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => onOpen(feature.view, feature.media)}
                >
                  {t(feature.action)}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="section-card" aria-labelledby="features-upcoming-heading">
        <div className="section-card__header">
          <div>
            <p className="eyebrow">{t("開発中")}</p>
            <h2 id="features-upcoming-heading">{t("まだ使えないもの")}</h2>
            <p>{t("内容や時期は変わることがあります。リンクは GitHub の開発ページを開きます。")}</p>
          </div>
        </div>
        <ul className="feature-list">
          {upcomingFeatures.map((feature) => (
            <li key={feature.id} className="feature-row">
              <div className="feature-row__copy">
                <h3>
                  {t(feature.name)}
                  <span className="feature-stage">{t(upcomingStageLabels[feature.stage])}</span>
                </h3>
                <p>{t(feature.description)}</p>
              </div>
              <div className="feature-row__actions">
                {feature.links.map((link) => (
                  <a
                    key={link.url}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`${t(feature.name)}: ${t(link.label)}`}
                  >
                    {t(link.label)}
                  </a>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export default FeatureGuidePanel;
