import fox from "../assets/showcase/fox.webp";
import girl from "../assets/showcase/girl.webp";
import paper from "../assets/showcase/paper.webp";
import sky from "../assets/showcase/sky.webp";
import town from "../assets/showcase/town.webp";
import wave from "../assets/showcase/wave.webp";
import whale from "../assets/showcase/whale.webp";
import box from "../assets/showcase/shape-box.webp";
import cone from "../assets/showcase/shape-cone.webp";
import crystal from "../assets/showcase/shape-crystal.webp";
import cylinder from "../assets/showcase/shape-cylinder.webp";
import sphere from "../assets/showcase/shape-sphere.webp";
import torus from "../assets/showcase/shape-torus.webp";

/** Still pictures only: nothing on a slide moves, and only a press changes the slide. */
export type SlideVisual =
  | { kind: "pictures"; pictures: { src: string; alt: string }[] }
  | {
      kind: "choices";
      rows: { label: string; options: string[]; chosen: number }[];
      resultLabel: string;
      result: string;
    }
  | { kind: "shelves"; shelves: { src: string; name: string; note: string }[] };

/** The picture side of each slide, by the id in `availableFeatures`. */
export const slideVisuals: Record<string, SlideVisual> = {
  "image-presets": {
    kind: "pictures",
    pictures: [
      { src: whale, alt: "夜の港町の空を泳ぐクジラ" },
      { src: girl, alt: "ランタンを持つ、黄色いレインコートの人物" },
      { src: fox, alt: "雪の中のキツネ" },
      { src: paper, alt: "紙で作った灯台" },
      { src: sky, alt: "雲の上の桟橋に座る人物" },
      { src: wave, alt: "浮世絵風の大波と灯台" },
    ],
  },
  "easy-creation": {
    kind: "choices",
    rows: [
      { label: "画風", options: ["アニメ風", "挿絵風", "水彩風"], chosen: 0 },
      { label: "衣装", options: ["私服", "ドレス", "和服"], chosen: 2 },
      { label: "表情", options: ["微笑み", "クール", "照れ顔"], chosen: 0 },
      { label: "構図", options: ["顔アップ", "上半身", "全身"], chosen: 1 },
      { label: "背景", options: ["桜並木", "海辺", "夜景"], chosen: 0 },
    ],
    resultLabel: "できあがるプロンプト",
    result:
      "anime screencap, cel shading, kimono, gentle smile, upper body, cherry blossom trees",
  },
  "3d": {
    kind: "pictures",
    pictures: [
      { src: torus, alt: "金色のドーナツ型" },
      { src: crystal, alt: "紫の結晶" },
      { src: box, alt: "赤い箱" },
      { src: sphere, alt: "青い球" },
      { src: cone, alt: "オレンジの円錐" },
      { src: cylinder, alt: "緑の円柱" },
    ],
  },
  "library-tags": {
    kind: "shelves",
    shelves: [
      { src: paper, name: "灯台シリーズ", note: "タグ「灯台」の作品だけ" },
      { src: girl, name: "お気に入りの人物", note: "タグ「人物」で、ハートを付けたもの" },
      { src: fox, name: "最近7日", note: "今週作ったものだけ" },
    ],
  },
  "prompt-organizer": {
    kind: "choices",
    rows: [
      { label: "写す範囲", options: ["顔", "上半身", "全身"], chosen: 2 },
      { label: "カメラの向き", options: ["正面", "横から", "見上げる"], chosen: 2 },
    ],
    resultLabel: "整えたプロンプト",
    result: "full body, low angle, girl holding a lantern, night harbor",
  },
  "model-download": { kind: "pictures", pictures: [{ src: town, alt: "夕暮れの港町" }] },
};

/** Pictures for the features still being built. They show the idea, not a result. */
export const upcomingPictures: Record<string, string> = {
  "image-edit": town,
  "image-to-video": sky,
  "game-export": box,
  "video-finishing": wave,
  "publication-package": fox,
  live2d: girl,
  "3d-avatar": crystal,
};
