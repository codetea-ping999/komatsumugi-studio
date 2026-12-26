# KomaTsumugi Studio

![KomaTsumugi Studio — 物語から絵コンテ、ライブラリ、MP4へ。制作工程のイメージ図。](docs/assets/studio-hero.svg)

物語から絵コンテ、画像・動画・音楽まで、手元の PC だけで一コマずつ紡ぐための制作スタジオです。
アプリ内の表示名は「Creative AI Studio」です。
開発中の版は [VERSION](VERSION) を参照してください。v1.1.0 はまだ公開していません。

## できること

- **物語から映像まで一続きに作れる**: ストーリーの下書き → 絵コンテ → シーンの画像・動画 → 字幕付き MP4 の書き出しまでを、同じ画面とジョブの仕組みで扱います。
- **画像・動画・音楽・3D をローカルで生成**: SDXL・FLUX.1-dev の画像、CogVideoX の動画、MusicGen の音楽は、対応するモデルの重みと実行環境を用意すればクラウドに送らずに手元で作れます。3D は重みなしで基本形の GLB を生成できます（試験機能）。
- **作ったものを探して使い回せる**: ライブラリで成果物を探し、比較し、プロジェクトにまとめ、作り直しや書き出しができます。3D はその場で回して確認できます。

重みが無くても、テンプレートのストーリー → 手続き型の絵コンテ → MP4 の書き出しまでは動きます。

## 画面

「つくる / ライブラリ / ストーリー / 比較 / 準備」の 5 画面です。`#/create` などの URL で直接開けます。
画面の言語は日本語と英語、テーマは色付き 10 種類とライト・ダークから選べます。

## すぐに起動

標準の `./setup.sh` による導入は macOS（Apple Silicon で手動検証）と Linux（Ubuntu で CI 検証）向けです。
Python 3.10〜3.14 に対応し、Python 3.12 と Node.js 24 を推奨します（[`.python-version`](.python-version)、[`.nvmrc`](.nvmrc)）。Python 3.15 以降は未対応です。

```bash
git clone https://github.com/codetea-ping999/komatsumugi-studio.git
cd komatsumugi-studio
./setup.sh                 # 依存関係と .env を用意します
./scripts/start_studio.sh  # API と Web UI を起動してブラウザを開きます
```

配布された tar.gz から入れる場合は [docs/release/install-from-artifact.md](docs/release/install-from-artifact.md) を見てください。
起動は `./scripts/run_studio.sh` で、Node は不要です。API は既定で手元（loopback）にだけ公開します。

Windows の Git Bash / MSYS2 / Cygwin では `./setup.sh` は開始前に終了します。標準導入を試す場合は WSL2 上の Linux を使ってください。Windows 11 ネイティブの既存 CUDA 環境では API・Web UI・画像生成 6 枚の限定的な実機確認済みですが、正式なネイティブ対応やクリーンインストールの保証ではありません。

試験的なデスクトップ版は Windows の NSIS Phase 1 まで実装済みです。macOS の `bootstrap.command`、コード署名・公証、リリースへのインストーラー添付は未実装です（[インストーラー設計](docs/release/installer.md)）。デスクトップ版は tar.gz の配布物には含まれません。

## v1.0 で約束する範囲

| 段階 | 主な機能 |
|---|---|
| Stable | ジョブの実行・キャンセル・再起動後のジョブ状態の整理（中断したジョブの再開はしません）、テンプレートのストーリー、手続き型の絵コンテ、MP4 の書き出し、ライブラリ |
| Preview | SDXL の画像、バリエーションの一括生成、評価の記録 |
| Experimental | FLUX.1-dev、MusicGen、CogVideoX、実 TTS、実 LLM、3D、デスクトップ版 |

実 TTS はローカルパッケージまたは別プロセスの endpoint が必要です。詳しい範囲と既知の問題は [詳細リファレンス](docs/reference.md#v10-で約束する範囲)、v1.1.0 の変更は [変更履歴](CHANGELOG.md) にあります。

## もっと詳しく

- [詳細リファレンス](docs/reference.md)（以前の README の全文。セットアップ手順、API の例、トラブルシューティング）
- [変更履歴](CHANGELOG.md)
- [設計](docs/architecture.md) / [設定](docs/configuration.md) / [モデルの配置](docs/model-download-guide.md)
- [リリース手順](docs/release/runbook.md) / [Git の運用](docs/git-workflow.md)

## ライセンス

本体は MIT License（[LICENSE](LICENSE)）です。依存パッケージは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を見てください。
生成に使うモデルは、それぞれのライセンスに従ってください（例: FLUX.1-dev は非商用）。
