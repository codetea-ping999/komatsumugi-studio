# リリース成果物からインストールする

> Windows でデスクトップアプリのインストーラー（NSIS `.exe`）を使う場合は
> [installer.md](installer.md) を参照してください。このページは tarball から
> 手で導入する手順です。

開発用チェックアウトではなく、配布された tarball から動かす手順です。
成果物には**ビルド済みの Web UI が含まれる**ため、実行時に Node も Vite も必要ありません。
モデルの重みは含まれないので、必要に応じて
[docs/model-download-guide.md](../model-download-guide.md) を参照して配置してください。

v1.0.0 から更新する場合は、新しい版を別のフォルダに入れ、作品と設定をコピーで移します。
手順は [upgrade-from-v1.0.md](upgrade-from-v1.0.md) にあります。v1.1.0 以降から新しい版に入れ替えるときは
[manage-studio.md](manage-studio.md)（更新・引っ越し・アンインストール）を使ってください。古いフォルダの上に展開しないでください。

## 前提

- 対応するのは macOS（Apple Silicon）です。Windows は WSL2 での試験的な利用だけです（候補版 rc.10 を 1 台で確認）。
  WSL2 の入れ方から起動までは [install-wsl2.md](install-wsl2.md) にあります。
- 対象外: Linux 機での利用、Intel Mac、グラフィックボードのない Windows PC（ノート PC を含む）、NPU を使った生成、
  Windows への直接の標準導入、メモリ 8GB の Mac での画像・音楽モデル
- WSL2 で NVIDIA の GPU を使う場合、CUDA は PyTorch と一緒に入る 12.8 です。ドライバは Windows 側だけに入れ、
  572.61 以上を目安にします（WSL2 の中には入れません）
- Python 3.10〜3.14（推奨は 3.12）。Python 3.15 以降には `torch~=2.10.0` の配布物がなく、
  手順 3 の `pip install` が失敗します
- Node.js は不要

## 手順

```bash
# 1. ダウンロードした tarball の SHA256 を照合する
sha256sum -c SHA256SUMS      # macOS では shasum -a 256 -c SHA256SUMS

# 2. 展開する（<VERSION> は VERSION ファイルの値。例: 1.0.0）
tar -xzf creative-ai-studio-v<VERSION>.tar.gz
cd creative-ai-studio-v<VERSION>

# 3. Python 環境を用意する（python3 が 3.15 以降を指す環境があるため、版を明示する）
python3.12 -m venv venv              # 3.12 が無ければ 3.10〜3.14 のいずれか
./venv/bin/python --version          # 3.10〜3.14 であることを確認する
./venv/bin/pip install --upgrade pip   # venv 同梱の pip は古いことがあるため
./venv/bin/pip install -r requirements.txt -c constraints.txt   # constraints.txt で検証済みの版に固定する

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

出どころの分からないモデルのフォルダは、「手元のモデルを配置…」でも `models/` への手でのコピーでも
置かないでください。v1.1.0 が使う Diffusers 0.37 は、モデルのフォルダに入っている Python のコードを
実行することがあります（CVE-2026-44513。0.38.0 より前の版が対象）。モデルは画面の「ダウンロード…」から
取得するのが安全です。詳しくは [README](../../README.md#手元のモデルを置くときの注意) を参照してください。
