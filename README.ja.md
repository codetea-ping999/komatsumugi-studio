# KomaTsumugi Studio

**物語を、一コマずつ映像へ。**

ストーリーの下書き、絵コンテ、素材の管理・再利用、MP4 の書き出しをひとつにつなぐ、ローカルファーストの制作環境です。モデルの重みが不要な基本フローから始め、必要に応じて対応する生成 AI モデルを追加できます。

![KomaTsumugi Studioのコンセプトイラスト：海辺の制作空間](docs/assets/studio-concept.jpg)

*本プロジェクト向けのコンセプトイラストです。Studioの実画面・生成成果ではありません。図中の音声・3Dはv1.1.0でサポートする基本フローの対象外です。*

[![CI](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/codetea-ping999/komatsumugi-studio/actions/workflows/ci.yml) [MIT License](LICENSE) · [リリース](https://github.com/codetea-ping999/komatsumugi-studio/releases) · [English](README.md)

## Studio で作った作品

![Studio で生成した画像 10 点：港町、ランプを持つ少女、雲の上の朝日、キツネ、空を泳ぐクジラ、切り絵の灯台、浮世絵風の海、嵐、大樹の図書館、瓶の中の灯台](docs/assets/showcase-gallery.jpg)

*画像：Animagine XL 4.0 と SDXL で生成し、SDXL の画像参照で約 2000px に描き直しました。*

![短編「灯をともす人」：黄色いレインコートの少女が、消えた灯台へランプを運ぶ](docs/assets/showcase-film.gif)

*28 秒の短編「灯をともす人」（ここでは 2 倍速）。生成した画像と動画 1 本を、Studio の書き出し機能で MP4 にまとめました。*

| ![夕暮れの灯台に寄せる波](docs/assets/showcase-lighthouse.gif) | ![朝日と雲海](docs/assets/showcase-clouds.gif) |
| --- | --- |

*文章からの動画生成：CogVideoX-2B。*

すべて v1.1.0（ローカル LLM の修正 #621 入り）を使い、Windows の PC 1 台（WSL2、GeForce RTX 3090 24GB）の中で生成しました。何度か作った中から選んだもので、結果はモデル・設定・PC によって変わります。使ったモデルは v1.1.0 では[試験的](#機能と提供範囲)な扱いで、同梱していません。ライセンスはモデルごとに異なります。

### Studio の画面

![生成した作品が並ぶ v1.1.0 の「ライブラリ」画面](docs/assets/library-ja.jpg)

*v1.1.0 の「ライブラリ」を Chrome で表示した画面です。rc.7 の画面例（合成データ）：[つくる](docs/assets/create-desktop.png)、[モバイル幅](docs/assets/create-mobile.png)。*

## KomaTsumugi の特徴

- **制作工程をひとつにつなぐ。** 物語、シーンのビジュアル、素材の比較、MP4 の書き出しを別々のツールで手作業せず、同じ環境で扱えます。
- **手元を中心に制作する。** PC 上で動作し、成果物はローカルのライブラリで管理します。外部プロバイダーは既定で無効です。
- **モデルの重みなしでも始められる。** テンプレートによるストーリー、手続き型の絵コンテ、成果物再利用、MP4 の書き出しが基本フローです。追加の学習済みモデルを利用する場合は、モデルの重み・実行環境・対応するハードウェアが必要です。

## 制作の流れ

```text
プロジェクト → 物語 → 絵コンテ → ライブラリ / 再利用 → MP4 書き出し
```

アプリ内の表示名は **Creative AI Studio** です。「つくる / ライブラリ / ストーリー / 比較 / 準備」の 5 画面があり、日本語と英語に対応しています。ナレーション・音楽は任意の追加工程です。

![構成図：安定提供の基本フローと任意のPreview・Experimental機能](docs/assets/studio-architecture.svg)

## すぐに始める

v1.1.0 で対応するのは Apple Silicon の Mac です。Python **3.12** と Node.js **24 LTS**（[Python 版](.python-version)、[Node 版](.nvmrc)）を準備して実行します。

```bash
git clone https://github.com/codetea-ping999/komatsumugi-studio.git
cd komatsumugi-studio
./setup.sh
./scripts/start_studio.sh
```

初回セットアップでは依存関係を導入するため、ネット接続が必要になる場合があります。配布アーカイブを使う場合は [成果物からの導入](docs/release/install-from-artifact.md) を参照してください。ビルド済み UI は `./scripts/run_studio.sh` で起動でき、実行時の Node.js は不要です。

**対応環境の注意：** v1.1.0 は Apple Silicon の Mac で確認しました。Windows は [WSL2](docs/release/install-wsl2.md) での試験的な利用だけです。最後の候補版 rc.10 を Windows 機 1 台（RTX 3090 24GB）で確かめました。上の作品は、その後に同じ PC で作ったものです。Intel Mac、Linux のパソコン、Windows への直接の導入は対象外です（Ubuntu は CI のテストだけに使っています）。[インストーラー設計](docs/release/installer.md) と [詳細リファレンス](docs/reference.md) を参照してください。

## 機能と提供範囲

v1.1.0 での機能の提供範囲を、次のように区別しています。

| 段階 | 主な機能 |
| --- | --- |
| **サポート**（Apple Silicon の Mac） | ランタイム安全性、ジョブ実行（単一レーン）、協調的キャンセル、再起動後の状態整理、限定された永続化、テンプレートのストーリー、手続き型絵コンテ、ライブラリ・再利用、MP4 書き出し |
| **プレビュー** | SSD-1B の画像、MusicGen Small の音楽（重みは非商用） |
| **試験的** | WSL2、SDXL、Animagine XL、FLUX.1-dev、LoRA、ほかの MusicGen、CogVideoX、実 TTS、ローカル LLM、基本の立体（3D）、バリエーション・バッチ生成、フィードバック・品質指標、セマンティック判定、デスクトップ版 |

最新の安定版は [v1.1.0](https://github.com/codetea-ping999/komatsumugi-studio/releases/tag/v1.1.0) です。`main` には未公開の変更が入ることがあり、[変更履歴](CHANGELOG.md)の Unreleased に書いています。再起動後の状態整理は、中断したジョブの再開を意味しません。品質指標は技術的な代理指標であり、芸術性や意味的な正しさの判定ではありません。[詳細な提供範囲](docs/reference.md#v110-で約束する範囲) と [変更履歴](CHANGELOG.md) を参照してください。

モデルは同梱されません。[モデルの配置](docs/model-download-guide.md) と各モデルのライセンスを確認してください（例：FLUX.1-dev と MusicGen は非商用制約あり）。実 TTS はローカルパッケージまたは別プロセスのエンドポイントが必要です。API は未認証・既定でループバック専用のため、適切な認証なしに外部公開しないでください。学習済みモデルのランタイムは Python アダプターを実行する場合があるため、信頼できるバンドルだけを利用してください。

## ドキュメント

- [セットアップ・トラブルシューティングの詳細](docs/reference.md)
- [設計](docs/architecture.md) · [設定](docs/configuration.md) · [モデルの配置](docs/model-download-guide.md)
- [リリース手順](docs/release/runbook.md) · [Git の運用](docs/git-workflow.md) · [変更履歴](CHANGELOG.md)

## ライセンス

アプリ本体は [MIT License](LICENSE) です。依存パッケージの情報は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。モデルのライセンスは個別に適用されます。
