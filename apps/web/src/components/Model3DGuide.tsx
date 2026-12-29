import { useT } from "../i18n";

const today = [
  "6 つの形と、「金色の」のような言葉で決める色",
  "画面の上で回して確かめる",
  "GLB で保存して、Blender などへ渡す",
];
const later = [
  "レンガや木などの表面",
  "ゲーム用にまとめて書き出す",
  "絵からキャラクターの立体を作る",
];

/** What the 3D screen makes today, next to what is still being built. */
export function Model3DGuide() {
  const t = useT();
  return (
    <div className="model3d-guide">
      <div>
        <h3>{t("いまできること")}</h3>
        <ul>
          {today.map((text) => (
            <li key={text}>{t(text)}</li>
          ))}
        </ul>
      </div>
      <div>
        <h3>{t("開発中（まだ使えません）")}</h3>
        <ul>
          {later.map((text) => (
            <li key={text}>{t(text)}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
