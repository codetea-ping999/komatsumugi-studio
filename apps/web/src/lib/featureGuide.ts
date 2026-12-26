import type { StudioView } from "../hooks/useStudioView";
import type { MediaType } from "../components/promptFormTypes";

const repository = "https://github.com/codetea-ping999/komatsumugi-studio";

/** A feature that works today, with the screen that opens it. */
export type AvailableFeature = {
  id: string;
  name: string;
  description: string;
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
    id: "model-download",
    name: "モデルのダウンロード",
    description: "利用条件と容量を確かめて、AI モデルをアプリの中で取得できます。",
    view: "setup",
    action: "準備を開く",
  },
  {
    id: "image-presets",
    name: "画像のプリセット",
    description: "ポートレート、アニメ、シネマティックなどの設定を 1 回押すだけで入れられます。",
    view: "create",
    media: "image",
    action: "画像をつくる",
  },
  {
    id: "prompt-organizer",
    name: "構図を整える",
    description: "写す範囲やカメラの向きを選んで、画像の指示文を伝わりやすい順番に直します。英語への翻訳には、このパソコンで動く言語モデルが要ります。",
    view: "create",
    media: "image",
    action: "画像をつくる",
  },
  {
    id: "sound-effects",
    name: "レトロな効果音",
    description:
      "コインやジャンプなど 8 種類のゲーム風の短い音を WAV で作ります。「音声」で「効果音」を選びます。AI は使いません。",
    experimental: true,
    view: "create",
    media: "audio",
    action: "音声をつくる",
  },
  {
    id: "kokoro-voice",
    name: "声の読み上げ（Kokoro）",
    description:
      "日本語と英語の文章を、選んだ声で読み上げて WAV にします。「音声」で「声」を選びます。初回はモデル（約 0.3 GiB）と追加のソフトが必要です。",
    experimental: true,
    view: "create",
    media: "audio",
    action: "音声をつくる",
  },
  {
    id: "3d",
    name: "3D の基本の立体",
    description: "箱や球などの立体を作り、画面上で回して見られます。AI は使いません。",
    experimental: true,
    view: "create",
    media: "3d",
    action: "3Dをつくる",
  },
  {
    id: "library-tags",
    name: "タグと保存ビュー",
    description: "作ったものにまとめてタグを付け、よく使う絞り込みを保存できます。",
    view: "library",
    action: "ライブラリを開く",
  },
];

// Move an entry to availableFeatures in the change that ships it.
export const upcomingFeatures: readonly UpcomingFeature[] = [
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
