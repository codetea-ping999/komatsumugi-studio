# インストーラー設計 (ADR)

Status: Accepted (Phase 1 実装済み / Phase 2 以降は未実装)
Date: 2026-12-19

関連: [docs/desktop/architecture-decision.md](../desktop/architecture-decision.md)、
[docs/release/install-from-artifact.md](install-from-artifact.md)、
[docs/release/runbook.md](runbook.md)、
[docs/desktop/desktop-shell-runbook.md](../desktop/desktop-shell-runbook.md)

## Context

現状の配布物は 2 系統ある。

1. **ソース tarball + `scripts/run_studio.sh`** — ビルド済み Web UI を同梱するが、
   利用者が自分で `python3 -m venv venv` → `pip install -r requirements.txt` →
   `run_studio.sh` を実行する必要がある。`setup.sh` は POSIX シェル前提で、
   Windows では未対応として終了する（#506）。
2. **Tauri 2 デスクトップシェル** (`apps/desktop`) — `cargo tauri dev` で起動でき、
   既に動いているバックエンドに接続する。インストーラーは未設定で、`bundle` は
   `targets: "all"` とアイコンだけだった。

つまり現状は「技術者が開発チェックアウトで動かす」ことしか想定していない。
要求は **技術者でなくても導入できること**。

### 不変条件（設計の制約）

`docs/desktop/architecture-decision.md` が定める、崩してはいけない境界:

```text
Desktop resident != Python resident != CUDA resident != model resident
```

- Rust/Tauri コアは AI モデルを読まず、CUDA を初期化しない。
- デスクトップ起動が Python/FastAPI/CUDA/モデルランタイムを勝手に起動しない
  （PR #507 で「supervisor モジュールに限って backend の spawn を許す」という
  形に**縮小**されたが、撤廃はされていない）。
- `apps/desktop/scripts/check_no_backend_spawn.py` が Rust ソースを静的に検査し、
  許可リスト外のファイルに `Command::new` / `spawn` / `python` / `cuda` /
  `torch` / model-load が現れると CI が落ちる。

### 決定的な事実：バックエンドは大きい

`requirements.txt` は `torch~=2.10.0` / `torchaudio` / `diffusers` /
`transformers` / `accelerate` を含む。Windows の wheel だけで数 GB になる。
一方、Tauri シェルのバンドルは十数 MB。この 2 桁の差が設計を決める。

## Decision

### 1. 二層配布 — 「薄いシェル」＋「初回プロビジョニングされるランタイム」

| 層 | 中身 | サイズ | 配布方法 |
| --- | --- | --- | --- |
| Tier 1: デスクトップシェル | Tauri 2 の実行ファイル＋ビルド済み Web UI | 十数 MB | OS ネイティブのインストーラー |
| Tier 2: Studio ランタイム | Python ソース＋venv＋依存関係＋`.env`＋`data/`/`outputs/` | 数 GB | 初回セットアップでユーザー領域に配置 |

Tier 2 をインストーラーに**同梱しない**理由:

- **サイズ**: torch を含めると 3–5 GB のインストーラーになり、配信・署名・
  公証（macOS）のコストが跳ね上がる。
- **環境依存**: CUDA あり/なし、CPU 種別で入れるべき wheel が変わる。1 つの
  バイナリに焼き込むと、どの利用者にとっても最適でない組み合わせになる。
- **失敗の回復性**: 数 GB の `pip install` はネットワーク/プロキシで途中失敗する。
  インストーラーの中で失敗すると、NSIS/MSI はロールバックするしかなく、
  利用者は最初からやり直しになる。独立したセットアップなら**再実行で再開**できる。
- **不変条件**: Tier 2 を同梱すると「シェルのインストール = Python 環境の所有」に
  なり、上の境界が曖昧になる。層を分けることで境界がそのまま配布形態になる。

### 2. OS ごとの配布形態

| OS | 形式 | WebView | Tier 2 のセットアップ |
| --- | --- | --- | --- |
| Windows 11/10 | **NSIS (`.exe`)** を主、MSI を副 | WebView2 (`downloadBootstrapper`) | スタートメニューの `Creative AI Studio Setup` → `bootstrap.ps1` |
| macOS 12+ | `.dmg` | WKWebView（OS 同梱） | `bootstrap.command`（未実装） |
| Linux | AppImage と `.deb` | WebKitGTK 4.1 | `bootstrap.sh`（未実装） |

Windows で NSIS を主にする理由: per-user インストール（管理者権限不要）、
インストーラーフック (`installerHooks`) でスタートメニュー項目を足せる、
ja/en の言語切り替えができる。MSI は企業の集中配布用に残すが、WiX は
インストール後フックの自由度が低いため、セットアップ導線は NSIS 側に置く。

WebView2 は `downloadBootstrapper`（約 2 MB のブートストラッパを同梱し、
必要なときだけ実体を取得）。`embedBootstrapper` と違ってオフライン前提にならず、
`offlineInstaller` と違ってインストーラーが 100 MB 超にならない。

### 3. Tier 2 の置き場所と、シェルへの受け渡し

プロビジョニング先は **`%LOCALAPPDATA%\CreativeAIStudio\runtime`**（ユーザー領域）。
`Program Files` ではない。理由: venv・生成物・モデル重みは書き込み対象で、
管理者権限なしに書ける場所である必要がある。

シェルとランタイムの結合は、**既存のコードを 1 行も変えずに**成立する。
`apps/desktop/src-tauri/src/lib.rs` の `locate_dotenv` / （PR #507 の）
`locate_studio_root` が既に持っている優先順位をそのまま使う:

| 受け渡すもの | 書き込み先 | 読む側 |
| --- | --- | --- |
| `API_PORT` | `%APPDATA%\com.creativeaistudio.desktop\.env` | `locate_dotenv` の候補 3（インストール済みアプリ用） |
| チェックアウトの場所 | ユーザー環境変数 `CREATIVE_AI_STUDIO_ROOT` | `locate_studio_root` の候補 1 |
| チェックアウトの場所 | `%APPDATA%\com.creativeaistudio.desktop\.env` の `CREATIVE_AI_STUDIO_ROOT=` 行 | `locate_studio_root` の候補 3 |

`locate_studio_root` は app config dir **そのもの**をチェックアウトとして扱わない
（`.env` しか置かれないため）。インストール済みの実行ファイルは `Program Files` 配下にあり、
チェックアウトの中にはいない。そのため、インストール版がバックエンドの場所を知る経路は
環境変数 `CREATIVE_AI_STUDIO_ROOT` と、app config dir の `.env` に書いた
`CREATIVE_AI_STUDIO_ROOT=` 行の 2 つで、`bootstrap.ps1` は両方を書く。
これで PR #507 の `BackendSupervisor` はインストール版でもそのまま機能する（下記 4 を参照）。

macOS の `.app` を Finder や Dock から開くと、`~/.zshrc` で export した環境変数は届かない。
macOS ではセットアップ用スクリプトが未実装なので、`.env` の行
（`~/Library/Application Support/com.creativeaistudio.desktop/.env`）が自動起動の唯一の経路になる。

`is_studio_root()` は `scripts/run_api_dev.sh` と `apps/api/` の存在で判定するため、
プロビジョニングはリリース tarball の構造をそのまま保つ。

### 4. PR #507 (`feature/desktop-backend-supervisor`) との関係

PR #507 の `BackendSupervisor` は、バックエンドが到達不能なとき
`<root>\venv\Scripts\python.exe -m uvicorn apps.api.main:app` を spawn し、
アプリ終了時に `CTRL_BREAK_EVENT` で止める。これは本設計の Tier 2 と**競合しない**。
むしろ、

- 本設計は「venv を含むチェックアウトをユーザー領域に用意し、`CREATIVE_AI_STUDIO_ROOT`
  で指す」ところまでを担当し、
- #507 は「そこにあるものを起動・停止する」ところを担当する。

つまり #507 がマージされた時点で、インストール版は **アプリのアイコンを
ダブルクリックするだけ**でバックエンドごと立ち上がる。Phase 1 は #507 に依存せず
単独で動くよう、`bootstrap.ps1` がバックエンド起動用のショートカットも作る。

### 5. Rust コアには手を入れない（Phase 1）

Phase 1 の実装は `apps/desktop/src-tauri/src/**.rs` を変更しない。

- `check_no_backend_spawn.py` の許可リストを広げる必要がない。
- 同じ `lib.rs` を触る PR #507 とコンフリクトしない。
- 「インストーラーが Python 環境を用意し、シェルは何も spawn しない」という
  Phase 1 の性質が、コードの差分そのものに表れる。

## 実装フェーズ

### Phase 1（このコミットで実装済み）

1. `tauri.conf.json` の `bundle` に Windows 設定（NSIS per-user、ja/en、
   WebView2 `downloadBootstrapper`、`installerHooks`、`resources`、publisher/license）。
2. `apps/desktop/installer/windows/hooks.nsh` — インストール後にスタートメニュー項目
   `Creative AI Studio Setup` を作成。アンインストール後に自分が作った項目だけを削除し、
   **ユーザーデータは消さない**。
3. `apps/desktop/installer/windows/bootstrap.ps1` — 冪等な初回セットアップ:
   Python 3.10–3.14 の検出（`py` ランチャー優先、Microsoft Store のエイリアス
   スタブを除外）→ ランタイム配置（チェックアウト / tarball / GitHub リリース）→
   ディレクトリ作成 → `.env`（`setup.sh` と同内容）→ venv → `pip install` →
   `%APPDATA%\…\.env` と `CREATIVE_AI_STUDIO_ROOT` の書き込み →
   `start-backend.cmd` とスタートメニューのショートカット作成。
4. 本 ADR。

Phase 1 の完了条件は「`cargo tauri build` で Windows インストーラーが生成され、
インストール後にセットアップ導線が提示される」こと。

インストール後のレイアウト（実測）:

```text
%LOCALAPPDATA%\Creative AI Studio\
  creative-ai-studio-desktop.exe   ← Cargo の package name。productName ではない
  uninstall.exe
  bootstrap\bootstrap.ps1          ← bundle.resources は $INSTDIR 直下に展開される
  bootstrap\README.md
スタートメニュー\
  Creative AI Studio.lnk           ← Tauri 既定
  Creative AI Studio Setup.lnk     ← hooks.nsh が追加
  Creative AI Studio Backend.lnk   ← bootstrap.ps1 が追加
%LOCALAPPDATA%\CreativeAIStudio\runtime\   ← Tier 2（bootstrap.ps1 が作成）
```

`bundle.resources` の展開先と実行ファイル名は、どちらも直感に反する。
`$INSTDIR\resources\...` や `$INSTDIR\Creative AI Studio.exe` と書くと、
ビルドは通るのにショートカットだけが壊れる（インストールするまで気づけない）。

### Phase 2（未実装）

- `bootstrap.ps1` 相当をアプリ内の初回起動ウィザードから呼ぶ。バックエンドが
  到達不能かつ `CREATIVE_AI_STUDIO_ROOT` が未設定のとき、Studio UI ではなく
  セットアップ画面を出し、進捗を表示する。spawn は #507 の
  `backend_supervisor.rs`（許可リスト済みモジュール）に閉じ込める。
- macOS `.dmg` と Linux AppImage/deb の `bootstrap` スクリプト。
- `.github/workflows/release.yml` に OS マトリクスのバンドルジョブを追加し、
  インストーラーをリリース資産として添付する（現状は tarball のみ）。
- コード署名（Windows Authenticode / macOS 公証）。未署名のうちは
  SmartScreen と Gatekeeper の警告が出る。

### 明示的に採らなかった案

- **Python ランタイム埋め込み（python-build-standalone）**: サイズと
  CUDA wheel の環境依存が解決しない。将来 CPU 専用の軽量プロファイルを
  用意する場合には再検討の余地がある。
- **インストーラー内で `pip install` を実行**: 上記「失敗の回復性」の通り。
  10 分以上無言でブロックし、失敗すればロールバックされる。
- **Tauri sidecar としてバックエンドをバンドル**: sidecar は単一バイナリ前提で、
  数 GB の Python ツリーには向かない。ADR 本体も「将来の選択肢」として
  挙げるに留めている。

## 既知の制約（Phase 1 時点）

- Windows のみ。macOS / Linux のインストーラーは `cargo tauri build` で生成は
  できるが、Tier 2 のセットアップ導線がない。
- `bundle.targets` は `"all"` のままなので Windows では MSI も作ろうとする。
  MSI のビルドには WiX のダウンロードが必要で、**社内プロキシ環境では 407 で
  失敗する**（NSIS だけなら `cargo tauri build --bundles nsis`）。セットアップ
  導線は NSIS フック側にあるため、MSI で入れた場合は
  `bootstrap\bootstrap.ps1` を手動で実行する必要がある。
- インストーラーは未署名。
- `bootstrap.ps1` は Python をインストールしない。見つからない場合は
  `winget install --id Python.Python.3.12` を案内して終了する。
- 初回セットアップはアプリ本体ではなくスタートメニューの別項目から実行する
  （アプリ内ウィザードは Phase 2）。
- アンインストールしても `%LOCALAPPDATA%\CreativeAIStudio` と
  `CREATIVE_AI_STUDIO_ROOT` は残る（意図的）。完全に消す場合は手動で削除する。
- **supervisor 経由の起動は `.env` を読まない。** Python 側のどこも `load_dotenv()` を
  呼んでおらず、`.env` は `scripts/run_api_dev.sh` が `set -a; source .env` で
  プロセス環境に流し込んでいるだけ。#507 の `spawn_backend()` は `PYTHONUTF8` しか
  渡さないため、**`DB_PATH` / `OUTPUT_DIR` / `MODELS_ROOT` などが既定値に戻る**。
  `bootstrap.ps1` が生成する `start-backend.cmd` は `.env` を読み込むので影響を受けないが、
  アイコンから起動した場合（= supervisor 経由）は既定値になる。
  Rust 側で `.env` を子プロセス環境に流す修正が必要（この PR では Rust を触らないため未対応）。
- **環境変数の `CREATIVE_AI_STUDIO_ROOT` は、設定より後に起動したプロセスにしか届かない。**
  app config dir の `.env` にも同じ行を書くようにしたため、自動起動はこの制約を受けなくなった。
  以下は環境変数だけに頼っていたときの記録。
  `[Environment]::SetEnvironmentVariable(..., 'User')` はレジストリに書き、
  `WM_SETTINGCHANGE` をブロードキャストするので、Explorer（＝スタートメニュー）は
  取り込み直す。一方、**セットアップ前から開いているシェルやアプリの子プロセスは
  古い環境ブロックのまま**で、そこからアプリを起動してもバックエンドは自動起動しない。
  セットアップ直後はスタートメニューから起動すること。検証でもこの差が再現した
  （凍結された環境ブロックから起動 → spawn されず、環境変数を明示した子プロセスから
  起動 → spawn された）。
- モデルの重みは含まれない（[docs/model-download-guide.md](../model-download-guide.md)）。
- API は未認証。ループバックのみに bind する既定を変えないこと。
