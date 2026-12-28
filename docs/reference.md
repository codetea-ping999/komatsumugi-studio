# KomaTsumugi Studio

物語から絵コンテ、映像まで、一コマずつ紡ぐための制作環境です。
アプリ内の表示名は引き続き「Creative AI Studio」です。

ローカルで動作する Creative AI Studio。Story / Image / Video / Music を同じ Studio UI と
ジョブ基盤で扱います。機能ごとに v1.1.0 で約束する範囲が異なるため、まず
[v1.1.0 で約束する範囲](#v110-で約束する範囲) を確認してください。

サポートする主要ジャーニーはモデル weight を必要としません。

```text
Project -> Template Story -> Procedural Visual / Storyboard -> Gallery / Reuse -> Assembly MP4
```

ナレーション（TTS）と BGM（音楽生成）は任意の追加ステップであり、この主要ジャーニーの
必須要素ではありません。

## Goals

- ローカルで動作する生成AI Studio を作る
- Image / Video / Audio を後から追加できる構造にする
- モデル差し替え可能な設計にする
- Codex で並行開発しやすい責務分離を行う

## Repository Basics

- Git 管理前提の作業ルートは、この `README.md` があるディレクトリです
- 新規作業は `git clone https://github.com/codetea-ping999/komatsumugi-studio.git` で取得したリポジトリ直下で行ってください
- `.env`、`venv/`、`data/*.db`、`outputs/`、`apps/web/node_modules/` はローカル専用で Git には含めません
- 実モデル本体は Git 管理対象外です。`models/manifests/` と軽量な補助ファイルだけをリポジトリに含め、重い checkpoint や weight は各開発環境で配置します
- ブランチ、commit、PR、worktree、並列エージェント作業のルールは [docs/git-workflow.md](../docs/git-workflow.md) を参照してください

## すぐに起動

v1.1.0 で対応する OS は macOS（Apple Silicon）です。Windows の WSL2 は試験的（候補版 rc.10 を 1 台で確認、動作の約束なし）で、
Linux のパソコンは v1.1.0 では対象外です。CI は Ubuntu でテストを動かしていますが、これは Linux での動作の約束ではありません。
Windows への直接の導入は未対応で、`./setup.sh` は Git Bash / MSYS2 / Cygwin 上では開始前に終了します。
Windows で試す場合は WSL2 を使ってください（手順は [docs/release/install-wsl2.md](../docs/release/install-wsl2.md)）。
Mac は Apple Silicon だけが対象で、Intel Mac は対象外です（PyTorch 2.10 に Intel Mac 用の配布物がありません）。
グラフィックボードのない Windows PC（ノート PC を含む）と、NPU を使った生成も対象外です。
WSL2 で NVIDIA の GPU を使う場合、CUDA は PyTorch と一緒に入る 12.8 で、CUDA Toolkit を別に入れる必要はありません。
NVIDIA のドライバは Windows 側だけに入れ、572.61 以上を目安にしてください（WSL2 の中には入れません）。

推奨（canonical）バージョンは [`.python-version`](../.python-version)（Python 3.12）と
[`.nvmrc`](../.nvmrc)（Node.js 24 LTS）が唯一の定義元です。Python 3.10 / 3.11 と
Node.js 20.19+ / 22.12+ は移行用に引き続き動作しますが WARN になり、Python 3.10 未満と
Python 3.15 以降（`torch~=2.10.0` の配布物がない）、Node.js 20.19 未満（および 21.x / 22.12 未満の 22.x）は未対応です。
`./setup.sh`、`scripts/check_local_setup.py`、`make doctor` は同じ判定を使い、
未対応バージョンを開始前に検出します（バージョンだけ確認する場合は
`python3 scripts/check_local_setup.py --toolchain-only`）。

依存関係と `.env` を準備した後は、次の 1 コマンドで API と Web UI を起動します。

```bash
./scripts/start_studio.sh
```

これは開発用の起動です（API と Vite dev server を別々に立ち上げます）。
配布物から起動する場合は、ビルド済み Web UI を FastAPI が配信する本番用パスを使います。

```bash
./scripts/run_studio.sh
```

`run_studio.sh` は Node を実行時に必要としません。既定では loopback にのみ bind します。
配布された tarball から導入する手順は
[docs/release/install-from-artifact.md](../docs/release/install-from-artifact.md) にあります。
v1.0.0 から更新する場合は、別のフォルダに入れて作品をコピーで移します。手順は
[docs/release/upgrade-from-v1.0.md](../docs/release/upgrade-from-v1.0.md) にあります。

起動スクリプトはルートの `.env` にある `API_PORT` と `WEB_PORT` をそろえて
利用し、ブラウザを開きます。失敗時は表示された API / Web ログを確認してください。
すでに API または Vite を別の port / API URL で起動している場合は、先にそのプロセスを
停止してから実行してください。起動スクリプトは設定不一致を検出して再起動方法を案内します。

## v1.1.0 で約束する範囲

v1.1.0 は機能を「サポート」「プレビュー」「試験的」「対象外」の 4 つに分けます。
**コードが存在することはサポートを意味しません。**

### サポート（Stable）

macOS（Apple Silicon）での標準導入と、次の機能をサポートします。ここでの回帰はリリースブロッカーとして扱います。

| 機能 | 内容 |
|---|---|
| Runtime Safety | モデル runtime の所有権・load/unload の基盤。起動時に意図しないモデル / CUDA ロードを行いません |
| Job Lifecycle（単一レーン） | ジョブの作成・状態遷移・実行。単一の job runner スレッドで動作します |
| キャンセル / 起動時リカバリ | キュー済みジョブの協調的キャンセルと、再起動後の状態収束。生成の途中で終了したジョブは再開せず「失敗」として記録します（下の [用語の定義](#用語の定義)） |
| 永続化（v1 フローが必要とする範囲） | ジョブ DB と JSON データの読み書き。対応する引き継ぎ範囲は下記のとおりです |
| Template Text / Story | 決定的な template runtime による logline / beat sheet / scene list / 本文生成。weight 不要 |
| Procedural Visual / Storyboard | 手続き型のシーンビジュアル生成（`storyboard-video`）。weight 不要 |
| 決定的 Assembly | timeline から MP4 を書き出す工程 |
| Gallery / Reuse | 生成結果の一覧、詳細確認、再投入、export、project への紐付け |

heuristic quality score（`heuristic_local_v1`）はサポート対象の出力に付随しますが、その契約は
**技術品質の proxy 採点のみ**です。意味的な正しさや芸術性の判定は含みません。

### プレビュー（Preview）

動作を確かめて提供しますが、動作は約束しません。

| 機能 | 補足 |
|---|---|
| SSD-1B Image | 画面の「ダウンロード…」から取得できます（約 4.2 GiB、商用利用可）。Apple Silicon では MPS 実行時に安定性優先で `float32` を使います |
| MusicGen Small（音楽生成） | 画面の「ダウンロード…」から取得できます。重みは非商用ライセンス（CC BY-NC 4.0）で、作った曲は商用に使えません |

### 試験的（Experimental）

opt-in の機能です。動作の約束はありません。

| 機能 | 補足 |
|---|---|
| Windows での利用（WSL2） | WSL2 の Ubuntu で配布物を動かします。NVIDIA の GPU を積んだ PC が対象です。最後の候補版 rc.10 を 1 台（RTX 3090 24GB）で確かめました。手順は [docs/release/install-wsl2.md](../docs/release/install-wsl2.md) です |
| SDXL Image | 画面の「ダウンロード…」から取得できます |
| Anime SDXL（Animagine XL 4.0） | 画面の「ダウンロード…」から取得できます。本物の重みでの確認はまだです |
| LoRA | 自分で `models/loras/` に置きます。必要な `peft` は `requirements.txt` に入っています |
| FLUX.1-dev Image | 画面から取得できますが、先に Hugging Face での利用条件への同意とサインインが必要。非商用ライセンスです。negative prompt は使われません。Apple M1 Max での実測は未実施です |
| MusicGen Melody / Medium / Long-form | Melody は画面から取得できます（非商用ライセンス）。Medium と Long-form は画面から取得できず、手動の配置が必要です |
| ACE-Step 1.5 Turbo（歌入りの音楽生成） | v1.1.0 には含まれません（開発中）。別途インストールした ACE-Step と専用の Python 環境が必要 |
| ACE Music V1 Flash（歌入りの音楽生成、[ACE Music](https://acemusic.ai)） | v1.1.0 には含まれません（開発中）。別途インストールした Flash と専用の Python 環境が必要 |
| Stable Audio 3 Medium（歌のない音楽と効果音の生成、Powered by Stability AI） | v1.1.0 には含まれません（開発中）。Hugging Face での規約同意、実 weight、専用の Python 環境、NVIDIA GPU が必要 |
| CogVideoX / learned video | CogVideoX-2B は「準備」画面から取得できます。**learned runtime はモデルディレクトリ内の `runtime.py` / `adapter.py` を実行します。信頼できるバンドルのみ `MODELS_ROOT` に置いてください** |
| 実 TTS（VOICEVOX / kokoro / cloud） | VOICEVOX は別アプリで、インストールして起動しておく必要があります。kokoro と cloud は画面から有効にできず、manifest の編集が必要です |
| 実 LLM（GGUF / OpenAI 互換 endpoint）、「構図を整える」のローカル LLM | 既定の Story Engine は template runtime です。実 LLM は画面から有効にできず、manifest の編集とモデルの配置が必要です |
| 3D（基本形） | 重みは不要です。AI による 3D 生成ではありません |
| Variation Matrix / Batch | 軸展開による多重生成。既知の問題は下記 [既知の問題](#既知の問題) を参照 |
| Feedback / Calibration / metrics | 人手評価の記録と集計。較正用サンプルはまだ十分に蓄積されていません |
| Semantic Judge | `QUALITY_ENABLE_SEMANTIC_JUDGE=true` のときだけ動作します（既定 false） |
| WorkerPool / `JOB_LANES` | production に配線されていません。設定しても shipped runtime には影響しません |
| cloud / remote provider | `ALLOW_REMOTE_TEXT_ENDPOINTS` / `ALLOW_REMOTE_AUDIO_ENDPOINTS` / `ALLOW_CLOUD_PROVIDERS` はすべて既定 false です |
| Creative Bible | API から利用できますが、完結した UI は提供しません |
| Agent handshake / broker | 開発者向けの scaffold です |
| デスクトップ版（Desktop Shell、Windows インストーラー） | 配布 tar.gz とは別に提供します（tar.gz には含みません）。インストーラーは署名していません |

### 対象外

次の使い方は v1.1.0 の対象外です。

- Linux のパソコンでの利用（Windows 上の WSL2 は試験的）
- Intel Mac（PyTorch 2.10 に Intel Mac 用の配布物がありません）
- グラフィックボードのない Windows PC（ノート PC を含む）
- NPU を使った生成（v1.1.0 には NPU を使う機能がありません）
- Windows への直接の標準導入
- インターネットなど外部に公開しての利用（API は未認証です）
- 自分で改造した版
- メモリ 8GB の Mac での画像・音楽モデル

### 手元のモデルを置くときの注意

出どころの分からないモデルのフォルダを、「手元のモデルを配置…」や `models/` へのコピーで置かないでください。
v1.1.0 が使う Diffusers 0.37 は、モデルのフォルダに入っている Python のコードを実行することがあります
（CVE-2026-44513。0.38.0 より前の版が対象）。

- 画面の「ダウンロード…」は、決まった配布元の決まった版（コミット）だけを取得します。`.bin` や `.ckpt` など、
  読み込むときにコードを実行できる形式の重みは取得しません
- 「手元のモデルを配置…」は、フォルダの中の `.py` ファイルをコピーしません
- `models/` に自分でコピーしたフォルダや、`hf download`・`git clone` で入れたフォルダには、この確認がありません。
  中に `.py` ファイルがないかを確かめてください
- learned video runtime（`models/video/learned-runtime`）は、設計上 `runtime.py` / `adapter.py` を実行します

### バージョン

リポジトリルートの `VERSION` が唯一の版数です。`core/version.py` がこれを読み、
`GET /version` と `/openapi.json`、リリース成果物のファイル名、成果物スモークが
すべて同じ値から導出されます。実行中のインスタンスがどのリリースかは次で確認できます。

```bash
curl -s http://127.0.0.1:8000/version
```

版数の上げ方とタグの切り方は [docs/release/runbook.md](../docs/release/runbook.md) を参照してください。

### ライセンス

本体は MIT License（[LICENSE](../LICENSE)）です。依存パッケージのライセンスは
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) にまとめています
（`scripts/collect_third_party_notices.py` で生成）。

### 用語の定義

- **リカバリ**は「再起動後に状態とデータが収束すること」を指します。中断された実行中ジョブを
  再開することではありません。生成の途中で Studio が終了すると、そのジョブは再起動後に「失敗」
  （`process_interrupted`）として記録されます。続きからは作られないので、もう一度生成してください。
  中断を頼んでいたジョブは「中断」になります。まだ始まっていなかった（順番待ちの）ジョブは、
  再起動後に順に実行されます。保存済みの作品は残ります。
- **永続データの引き継ぎ**は、main の `55c4127` が生成した永続データ形式からの更新を回帰テスト
  しています。v1.0 と v1.1.0 は汎用的なマイグレーション基盤を導入しません。それより古い履歴上のスキーマは
  暗黙には保証しません。v1.0.0 からの移し方は [docs/release/upgrade-from-v1.0.md](../docs/release/upgrade-from-v1.0.md) にあります。

### 検証済みプラットフォーム

- macOS Apple Silicon: 手動検証
- Windows（WSL2）: 試験的（候補版 rc.10 を 1 台で確認。公開版 v1.1.0 での画像と音楽の生成は未確認）
- Ubuntu: CI でテストを動かしています。Linux のパソコンでの利用はサポートしません

これらは検証状況の表明です。サポートする範囲は上の [v1.1.0 で約束する範囲](#v110-で約束する範囲) です。

### 既知の問題

| 参照 | 内容 |
|---|---|
| [#422](https://github.com/codetea-ping999/komatsumugi-studio/issues/422) | runtime-surface AST guard の alias / dataflow 迂回の余地 |
| [#405](https://github.com/codetea-ping999/komatsumugi-studio/issues/405) | `JOB_LANES` / WorkerPool は production 未配線 |
| [#7](https://github.com/codetea-ping999/komatsumugi-studio/issues/7) / [#10](https://github.com/codetea-ping999/komatsumugi-studio/issues/10) | SDXL の実 weight を使った通し検証とドッグフードが未完了（SDXL は試験的） |

リリース範囲の管理点は
[Issue #425](https://github.com/codetea-ping999/komatsumugi-studio/issues/425) です。

## 企画メモ

- ローカルAIを「プロンプト＋調整」で運用するための実行プラン: [docs/local-ai-creative-studio-plan.md](../docs/local-ai-creative-studio-plan.md)
- 構想 → 執筆 → 素材生成 → ナレーション/BGM → 完成動画を 1 フローにする設計: [docs/multimedia-content-generation-plan.md](../docs/multimedia-content-generation-plan.md)

## アーキテクチャ詳細

全体の読み順は [docs/README.md](../docs/README.md)、コードの入口は [docs/codebase-guide.md](../docs/codebase-guide.md)、モデル解決の仕組みは [docs/model-system.md](../docs/model-system.md) を参照してください。

### レイヤー構成

- **Apps**: FastAPI（API）、React（Studio Web UI）
- **Core**: ジョブシステム、モデル管理、スキーマ定義、ストレージ
- **Generators**: メディア固有の生成処理（Image、Video、Audio）
- **Models**: モデル・マニフェスト格納

### データフロー

1. UI/API が生成リクエストを受け取る
2. API が JobService にジョブ作成を依頼
3. JobService がジョブをエンキュー
4. JobRunner が Queue からジョブを取得
5. Generator が実際の生成処理を実行
6. 結果を保存してイベントを発行
7. quality evaluator が技術品質 proxy を採点
8. UI が polling と job history 表示で状態を表示

## Success Metrics

- **Image success rate**: `succeeded / total` を `/metrics/summary` で集計
- **Save success rate**: succeeded job のうち output file が存在する割合を集計
- **Image quality score**: 解像度、露出、コントラスト、ディテール、クリッピングから heuristic 採点
- **Audio quality score**: クリッピング、無音率、音量、ダイナミクス、長さから heuristic 採点
- **Video quality score**: 解像度、フレーム数、明るさ、輪郭量、フレーム差分から heuristic 採点
- **Business readiness score**: 技術品質 proxy を業務利用観点で再重み付けした補助指標
- **Semantic alignment score**: optional な local judge model による prompt alignment 採点

補足:

- semantic fidelity や芸術性は現状の自動判定には含めていません
- 現在の quality score は `heuristic_local_v1` で、技術品質の proxy です
- semantic judge は `QUALITY_ENABLE_SEMANTIC_JUDGE=true` のときだけ動作します

## プロジェクト構造

## Repository Structure

```text
creative-ai-studio/
├─ apps/
│  ├─ api/
│  └─ web/
├─ core/
│  ├─ schemas/
│  ├─ jobs/
│  ├─ models/
│  ├─ storage/
│  ├─ projects/
│  └─ events/
├─ generators/
│  ├─ base.py
│  ├─ image/
│  ├─ video/
│  └─ audio/
├─ models/
├─ outputs/
├─ docs/
│  ├─ api-contract.md
│  ├─ codebase-guide.md
│  ├─ initial_issues.md
│  ├─ local-ai-creative-studio-plan.md
│  ├─ model-download-guide.md
│  ├─ model-system.md
│  ├─ next-tasks.md
│  ├─ setup-guide.md
│  ├─ codex/
│  │  ├─ task-template.md
│  │  ├─ development-board-template.md
│  │  ├─ monitor-thread-template.md
│  │  ├─ integration-review-task.md
│  │  ├─ integration-fix-task.md
│  │  └─ e2e-validation-task.md
│  └─ checklists/
│     ├─ integration-checklist.md
│     ├─ core-review-checklist.md
│     ├─ api-review-checklist.md
│     ├─ generator-review-checklist.md
│     └─ ui-review-checklist.md
├─ scripts/
└─ tests/
```

## ドキュメント

- [Documentation Guide](../docs/README.md) - まず読む順番とドキュメントの使い分け
- [Codebase Guide](../docs/codebase-guide.md) - コードを勉強しながら読むための入口
- [API Contract](../docs/api-contract.md) - APIスペック
- [Setup Guide](../docs/setup-guide.md) - セットアップと起動確認
- [Model System](../docs/model-system.md) - manifest、resolver、runtime cache の構成
- [Model Download Guide](../docs/model-download-guide.md) - モデル配置と manifest 管理
- [Release Runbook](../docs/release/runbook.md) - 版数の扱いとリリース手順
- [Install from Artifact](../docs/release/install-from-artifact.md) - 配布物からの導入手順
- [Upgrade from v1.0](../docs/release/upgrade-from-v1.0.md) - v1.0.0 から作品を移す手順
- [Install on WSL2](../docs/release/install-wsl2.md) - Windows の WSL2 に配布物を入れる手順（試験的）
- [Validation Window](../docs/release/validation-window.md) - RC を実機で検証する手順と所見の記録
- [CHANGELOG](../CHANGELOG.md) - リリースごとの利用者向け変更点
- [Issue Execution Plan](../docs/issue-execution-plan.md) - v0.3 期の着手順（履歴。v1.0 の正は Issue #425）
- [Next Tasks](../docs/next-tasks.md) - v0.3 トラックの内訳（履歴）
- [Initial Issues](../docs/initial_issues.md) - 初期段階での課題

補足:

- `docs/history/` に履歴資料（`README_v0.2.md`、`IMPLEMENTATION_SUMMARY.md`、`REPAIR_COMPLETE.md`、`COMPLETION_CHECKLIST.md`、`LFS_FIX_REPORT.md`）をまとめています
- 現在の構造理解や学習には、まず `docs/README.md` と `docs/codebase-guide.md` から読むのを推奨します

## トラブルシューティング

### Python パッケージのインストール失敗

```bash
# キャッシュをクリアして再試行
pip install --upgrade pip setuptools wheel
pip install -r requirements.txt -c constraints.txt --no-cache-dir
```

### ポート既に使用中エラー

```bash
# 異なるポートで起動（.env の API_PORT が優先されるので、.env の値を変える）
#   .env: API_PORT=8001
./scripts/run_api_dev.sh

# または使用中のプロセスを確認（macOS/Linux）
lsof -i :8000
# 自分が起動した Studio だと確かめてから、通常の終了で止める
kill <PID>
```

### Node.js パッケージエラー

```bash
# キャッシュをクリア
cd apps/web
rm -rf node_modules package-lock.json
npm install
```

### モデルが見つからないエラー

```bash
# models/manifests/ ディレクトリにモデルマニフェストが存在することを確認
ls -la models/manifests/

# モデルレジストリのリセット
# (必要に応じて models/manifests/ 内のマニフェストを確認)
```

## セットアップと実行手順

### クイックセットアップ（推奨）

初めて環境を構築する場合は、自動セットアップスクリプトを使用してください：

```bash
# リポジトリのルートディレクトリで実行
chmod +x setup.sh
./setup.sh
```

このスクリプトは以下を自動実行します：
- ✅ Python 仮想環境の作成
- ✅ 依存パッケージのインストール
- ✅ 必要なディレクトリ構造の作成
- ✅ SQLite データベースの初期化
- ✅ Web UI パッケージのインストール
- ✅ 環境設定ファイルの作成
- ✅ image / audio / video 出力ディレクトリの作成

セットアップ後の一括検証は次の 1 コマンドで実行できます。

```bash
./venv/bin/python scripts/verify_local_stack.py --start-api
```

この検証は以下をまとめて実行します。

- `scripts/check_local_setup.py --skip-runtime-files`
- `apps/web` の `npm test`
- `apps/web` の `npm run build`
- `pytest -q`
- 一時起動した API に対する `/health` と `/models` の smoke check

標準検証は一時ディレクトリ内の DB・project/feedback・生成出力と、空いている
loopback port を使います。既存の `data/`、`outputs/`、起動中の 8000 port には触れません。

### 手動セットアップ

スクリプトが使用できない場合は、以下の手順を実行してください：

#### 前提条件

- Python: 推奨は `.python-version`（3.12）。3.10 / 3.11 は移行用に WARN で継続
- Node.js: 推奨は `.nvmrc`（24 LTS）。20.19+ / 22.12+ は WARN で継続
- npm

#### ステップ 1: Python 環境の構築

```bash
# リポジトリのルートディレクトリに移動
cd komatsumugi-studio

# 仮想環境を作成（推奨）
python3 -m venv venv
source venv/bin/activate  # Linux/macOS
# または
# venv\Scripts\activate  # Windows

# 依存パッケージをインストール（constraints.txt で検証済みの版に固定）
pip install -r requirements.txt -c constraints.txt
```

#### ステップ 2: ディレクトリ構造を作成

```bash
# 出力ディレクトリの作成
mkdir -p outputs/images outputs/audio outputs/videos

# データディレクトリの作成
mkdir -p data data/projects data/feedback
```

#### ステップ 3: データベース初期化

```bash
# Python スクリプトでデータベースを初期化
python3 << 'EOF'
from pathlib import Path
from core.storage.repositories.job_repository import JobRepository

db_path = Path("data/jobs.db")
repo = JobRepository(str(db_path))
print(f"Database initialized at: {db_path}")
EOF
```

#### ステップ 4: 環境設定ファイルを作成

```bash
# .env.example から .env を作成
cp .env.example .env

# 必要に応じて .env を編集
# nano .env または vi .env
```

#### ステップ 5: Web UI パッケージをインストール

```bash
cd apps/web
npm install
cd ../..
```

#### ステップ 6: ローカルモデルを配置

**サポートする主要ジャーニーに weight の配置は不要です。** Template Story（`./models/text/template-writer`）と
Procedural Visual（`./models/video/procedural`）はリポジトリに含まれる weight 不要の runtime です。

実モデル本体は Git に含まれていないため、プレビューと試験的な機能を使う場合だけ用意します。
Studio を起動してから、「つくる」または「準備」画面の「ダウンロード…」で取得するのがいちばん簡単です。
SSD-1B（約 4.2 GiB）、SDXL、Anime SDXL、FLUX.1-dev、MusicGen Small / Melody、CogVideoX-2B に対応しています。
自分で置く場合の配置先は次のとおりです。

- image（プレビュー / SSD-1B）: `./models/image/ssd-1b`
- image（試験的 / SDXL）: `./models/image/sdxl`
- audio（プレビュー / MusicGen Small）: `./models/audio/musicgen-small`
- video（試験的 / CogVideoX・learned）: `./models/video/cogvideox-2b`、`./models/video/learned-runtime`

詳細は [docs/model-download-guide.md](../docs/model-download-guide.md) を参照してください。

learned video runtime はモデルディレクトリ内の `runtime.py` / `adapter.py` を実行します。
信頼できるバンドルだけを `MODELS_ROOT` に配置してください。

## 起動手順

### サーバーの起動

#### 1. API サーバーを起動（ターミナル1）

```bash
# 仮想環境が有効であることを確認
source venv/bin/activate  # 既に有効な場合は不要

# API サーバーをポート 8000 で起動
./scripts/run_api_dev.sh
```

このスクリプトは以下を行います。

- ルートの `.env` を自動で読み込む
- `venv` や `apps/web/node_modules` を監視対象から外し、`watchfiles` の無限リロードを避ける

API が起動し、以下のエンドポイントにアクセスできます：
- **API Docs (Swagger UI)**: http://localhost:8000/docs
- **Health Check**: http://localhost:8000/health
- **Models List**: http://localhost:8000/models
- **Jobs**: http://localhost:8000/jobs
- **Metrics**: http://localhost:8000/metrics/summary
- **LoRA Catalog**: http://localhost:8000/catalog/loras

#### 2. Web UI を起動（ターミナル2）

```bash
cd apps/web
npm run dev
```

Web UI が起動し、http://localhost:5173 でアクセスできます。
Web UI の接続先変更は [apps/web/.env.example](../apps/web/.env.example) を参考に `apps/web/.env` で行います。

Job runner は API プロセス内で自動起動します。追加のターミナルは不要です。

### サーバーの状態確認

```bash
# API がアクティブか確認
curl http://localhost:8000/health

# 利用可能なモデル一覧を表示
curl http://localhost:8000/models
```

## API 使用例

### ヘルスチェック

```bash
curl http://localhost:8000/health
```

### 利用可能なモデルを取得

```bash
curl http://localhost:8000/models
```

### 画像生成をキューイング

```bash
curl -X POST http://localhost:8000/generate/image \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "a cat sitting on a beach",
    "model_id": "sdxl",
    "negative_prompt": "ugly, blurry",
    "seed": 42,
    "output_format": "png",
    "params": {}
  }'
```

レスポンス例：
```json
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "queued"
}
```

### ジョブの状態確認

```bash
curl http://localhost:8000/jobs/{job_id}
```

## 設定フォルダ・ファイル

### ディレクトリ構造

```
komatsumugi-studio/
├── venv/                 # Python 仮想環境（自動作成）
├── data/                 # データファイル（自動作成）
│   └── jobs.db          # ジョブデータベース
├── outputs/             # 生成結果（自動作成）
│   └── images/          # 生成画像の保存先
├── node_modules/        # Node 依存（npm install で作成）
├── .env                 # API / bootstrap 用環境変数
├── apps/web/.env        # Web UI 用環境変数
├── .env.example         # 環境変数テンプレート
└── setup.sh            # セットアップスクリプト
```

### 環境変数ファイル

API 用:

```bash
cp .env.example .env
```

Web UI 用:

```bash
cp apps/web/.env.example apps/web/.env
```

主要な設定項目:

- API / bootstrap の設定は `./.env`
- Web UI の設定は `apps/web/.env`
- モデルと runtime の詳細は [docs/model-system.md](../docs/model-system.md) を参照

| 変数名 | デフォルト値 | 説明 |
|--------|-------------|------|
| `API_HOST` | `127.0.0.1` | API バインドアドレス。既定では loopback 以外を拒否します。 |
| `ALLOW_UNSAFE_API_BIND` | `0` | `1` の場合のみ非 loopback bind を許可。API は無認証のため、ネットワーク公開リスクを理解した場合だけ使用します。 |
| `API_PORT` | `8000` | API ポート番号 |
| `WEB_PORT` | `5173` | Studio Web UI のポート。API の CORS 設定にも使われます。 |
| `DB_PATH` | `./data/jobs.db` | SQLite データベースファイルパス |
| `MODELS_ROOT` | `./models` | モデル関連ファイルのルートディレクトリ |
| `MODELS_MANIFEST_ROOT` | `./models/manifests` | manifest 探索ディレクトリ |
| `OUTPUT_DIR` | `./outputs` | 出力ルートディレクトリ |
| `OUTPUT_IMAGE_DIR` | `./outputs/images` | 画像出力ディレクトリ |
| `LOG_LEVEL` | `INFO` | ログレベル（DEBUG, INFO, WARNING, ERROR） |
| `MAX_CACHED_MODELS` | `1` | runtime cache の最大件数 |

## セットアップ完了の確認

セットアップが完了したら、以下で動作確認をしてください：

### 1. API の稼働確認

```bash
# API の起動
./scripts/run_api_dev.sh

# 別のターミナルでヘルスチェック
curl http://localhost:8000/health
```

期待される応答：
```json
{"status":"ok"}
```

### 2. モデルの確認

```bash
curl http://localhost:8000/models
```

### 3. サンプル画像生成リクエスト

```bash
curl -X POST http://localhost:8000/generate/image \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "a beautiful sunset over mountains",
    "model_id": "sdxl",
    "negative_prompt": "ugly, blurry",
    "seed": 42
  }'
```

レスポンス例：
```json
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "queued"
}
```

### 4. Web UI の動作確認

```bash
# Web UI の起動
cd apps/web
npm run dev

# ブラウザで http://localhost:5173 を開く
```

## 開発ガイド

### テストの実行

```bash
# 全テストを実行
python -m pytest tests/

# 特定のテストを実行
python -m pytest tests/test_job_pipeline.py -v

# カバレッジ付きで実行
python -m pytest --cov=core tests/
```

### キーとなるコードモジュール

- [core/jobs/service.py](../core/jobs/service.py) - ジョブ管理の中核
- [core/models/service.py](../core/models/service.py) - モデル管理システム
- [generators/base.py](../generators/base.py) - ジェネレータの基盤
- [apps/api/main.py](../apps/api/main.py) - API エントリーポイント
- [apps/web/src/App.tsx](../apps/web/src/App.tsx) - Web UI メインコンポーネント

### 新しいエンドポイント追加

1. [apps/api/routes/](../apps/api/routes/) に新しいルータを追加
2. [apps/api/main.py](../apps/api/main.py) に `include_router()` で登録
3. FastAPI Docs (http://localhost:8000/docs) で自動的にドキュメントが生成
