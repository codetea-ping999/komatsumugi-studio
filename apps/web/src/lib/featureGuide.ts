import type { StudioView } from "../hooks/useStudioView";
import type { MediaType } from "../components/promptFormTypes";

const repository = "https://github.com/codetea-ping999/komatsumugi-studio";

/** A feature that works today, with the screen that opens it. */
export type AvailableFeature = {
  id: string;
  name: string;
  description: string;
  /** How to use it, in the order the user does it. */
  steps: readonly string[];
  experimental?: boolean;
  view: StudioView;
  media?: MediaType;
  action: string;
};

/** A feature that cannot be used from the Studio yet. */
export type UpcomingFeature = {
  id: string;
  name: string;
  description: string;
  /** prototype: code exists in a draft. planned: only discussed so far. */
  stage: "prototype" | "planned";
  links: { label: string; url: string }[];
};

export const availableFeatures: readonly AvailableFeature[] = [
  {
    id: "image-presets",
    name: "作風を選んで画像",
    description: "作りたいものを書いて、作風の絵を押すだけ。気に入った作風は複製して、自分用に変えて残せます。",
    steps: [
      "作りたいものを言葉で書く",
      "作風の絵を押す",
      "「生成する」を押す",
    ],
    view: "create",
    media: "image",
    action: "画像をつくる",
  },
  {
    id: "easy-creation",
    name: "かんたん創作",
    description: "自分のキャラクターを登録し、画風・衣装・表情・構図・背景をボタンで選んで、画像の指示文を作ります。",
    steps: [
      "「つくる」で「選んで作る」を開く",
      "画風や衣装をボタンで選ぶ",
      "迷ったら「残りをおまかせで反映」",
    ],
    view: "create",
    media: "image",
    action: "画像をつくる",
  },
  {
    id: "3d",
    name: "3D の基本の立体",
    description: "6 つの形から選んで色を言葉で足すと、画面上で回して見られる立体になります。AI は使いません。",
    experimental: true,
    steps: [
      "形を絵から選ぶ",
      "「金色の」のように色を書く",
      "画面で回して、GLB で保存する",
    ],
    view: "create",
    media: "3d",
    action: "3Dをつくる",
  },
  {
    id: "library-tags",
    name: "タグと棚",
    description: "タグを付けておくと、よく見る組み合わせを「棚」に置けます。次からは 1 回押すだけで、その作品だけになります。",
    steps: [
      "作品をまとめて選んでタグを付ける",
      "見たい条件に絞る",
      "「いまの条件を棚に置く」で保存する",
    ],
    view: "library",
    action: "ライブラリを開く",
  },
  {
    id: "prompt-organizer",
    name: "構図を整える",
    description: "写す範囲やカメラの向きを選んで、画像の指示文を伝わりやすい順番に直します。英語への翻訳には、このパソコンで動く言語モデルが要ります。",
    steps: [
      "プロンプトを書く",
      "写す範囲と向きを選ぶ",
      "整えた文を確かめて入れる",
    ],
    view: "create",
    media: "image",
    action: "画像をつくる",
  },
  {
    id: "model-download",
    name: "モデルのダウンロード",
    description: "利用条件と容量を確かめて、AI モデルをアプリの中で取得できます。",
    steps: [
      "作りたい種類を選ぶ",
      "容量と利用条件を確かめる",
      "終わったらそのまま作り始める",
    ],
    view: "setup",
    action: "準備を開く",
  },
];

// Move an entry to availableFeatures in the change that ships it.
export const upcomingFeatures: readonly UpcomingFeature[] = [
  {
    id: "image-edit",
    name: "画像を言葉で手直し",
    description: "選んだ画像に「ここをこう変えて」と書いて、元の画像を残したまま別案を作ります。",
    stage: "prototype",
    links: [{ label: "開発の状況", url: `${repository}/pull/546` }],
  },
  {
    id: "image-to-video",
    name: "画像から動画",
    description: "選んだ画像を最初の場面にして、短い動画を作ります。",
    stage: "prototype",
    links: [{ label: "開発の状況", url: `${repository}/pull/545` }],
  },
  {
    id: "game-export",
    name: "ゲーム用に書き出す",
    description: "作った画像・音・立体を、Unity、Unreal、Godot で使える形にまとめます。",
    stage: "prototype",
    links: [{ label: "開発の状況", url: `${repository}/pull/604` }],
  },
  {
    id: "publication-package",
    name: "投稿用の書き出し",
    description: "画像と投稿文をまとめて、この端末に保存します。自動では投稿しません。",
    stage: "prototype",
    links: [{ label: "開発の状況", url: `${repository}/pull/543` }],
  },
  {
    id: "video-finishing",
    name: "動画に環境音とタイトル",
    description: "短い動画に音とタイトルを足して仕上げます。",
    stage: "planned",
    links: [{ label: "開発の状況", url: `${repository}/issues/552` }],
  },
  {
    id: "live2d",
    name: "Live2D の着せ替え",
    description:
      "手持ちの Live2D モデルを作品と結び付け、衣装を切り替えて比べる機能です。いまは別アプリ「Live2D Desktop」で試作していて、この Studio からはまだ使えません。",
    stage: "prototype",
    links: [
      { label: "開発の状況", url: `${repository}/issues/551` },
      { label: "Live2D Desktop", url: "https://github.com/codetea-ping999/live2d_desktop_app" },
    ],
  },
  {
    id: "3d-avatar",
    name: "3D アバター",
    description: "人型のキャラクターを 3D で扱う方法を検討しています。",
    stage: "planned",
    links: [{ label: "開発の状況", url: `${repository}/issues/521` }],
  },
];

export const upcomingStageLabels: Record<UpcomingFeature["stage"], string> = {
  prototype: "試作中",
  planned: "検討中",
};
