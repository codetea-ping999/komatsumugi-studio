# リリース成果物からインストールする

開発用チェックアウトではなく、配布された tarball から動かす手順です。
成果物には**ビルド済みの Web UI が含まれる**ため、実行時に Node も Vite も必要ありません。
モデルの重みは含まれないので、必要に応じて
[docs/model-download-guide.md](../model-download-guide.md) を参照して配置してください。

## 前提

- Python 3.12（推奨。リリースの実機確認はこの版で行っています）
  - 3.10 / 3.11 も動きますが推奨外です。
  - 3.13 以降は未検証です。依存の `torch~=2.10.0` に対応する配布物がない版ではインストールに
    失敗します（v1.1.0-rc.2 の確認で、Python 3.15 では `torch` が見つからず失敗しました）。
  - `python3` が 3.12 以外を指す場合は、`python3.12` を入れて（macOS なら
    `brew install python@3.12` など）手順 3 でそれを使ってください。
- Node.js は不要

## 手順

```bash
# 1. ダウンロードした tarball の SHA256 を照合する
sha256sum -c SHA256SUMS      # macOS では shasum -a 256 -c SHA256SUMS

# 2. 展開する（<VERSION> は VERSION ファイルの値。例: 1.0.0）
tar -xzf creative-ai-studio-v<VERSION>.tar.gz
cd creative-ai-studio-v<VERSION>

# 3. Python 環境を用意する（Python 3.12 で作る。上の「前提」を参照）
python3.12 --version                   # Python 3.12.x と出ること
python3.12 -m venv venv
./venv/bin/python --version            # venv も 3.12.x であること
./venv/bin/pip install --upgrade pip   # venv 同梱の pip は古いことがあるため
./venv/bin/pip install -r requirements.txt

# 4. 起動する（ビルド済み UI を API と同じ origin で配信）
./scripts/run_studio.sh
```

既定では `http://127.0.0.1:8000` で起動します。port を変える場合はルートの `.env` に
`API_PORT` を設定してください。

macOS の Safari は既定で `.tar.gz` を自動展開するため、手順 1 の照合ができないことが
あります。その場合は `curl -LO <URL>` で tarball と `SHA256SUMS` を取得するか、Safari の
「ダウンロード後、"安全な"ファイルを開く」を無効にしてからダウンロードしてください。

## 起動後の確認

```bash
curl -s http://127.0.0.1:8000/health    # {"status":"ok"}
curl -s http://127.0.0.1:8000/version   # {"version":"...","release_tag":"v..."}
```

`/version` が返す `release_tag` は、その成果物を切り出したタグと一致します。
ダウンロードしたものが意図したリリースかどうかは、ここで確認できます。

## セキュリティ上の注意

API は未認証です。`scripts/run_studio.sh` はループバック以外への bind を既定で拒否し、
`ALLOW_UNSAFE_API_BIND=1` を明示した場合にのみ許可します。ネットワークに露出させる
場合は、その前段で認証を用意してください。

外部通信のガード（`ALLOW_REMOTE_TEXT_ENDPOINTS`、`ALLOW_REMOTE_AUDIO_ENDPOINTS`、
`ALLOW_CLOUD_PROVIDERS`）はすべて既定で閉じています。

`MODELS_ROOT` に置いたモデルディレクトリ内の `runtime.py` / `adapter.py` は、
`LearnedVideoLoader` によって読み込まれ実行されます（設計上の任意コード実行）。
信頼できるモデルバンドルのみを配置してください。
