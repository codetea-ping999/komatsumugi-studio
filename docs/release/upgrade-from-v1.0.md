# v1.0.0 から v1.1.0 へ作品を移す

v1.1.0 は、v1.0.0 とは**別のフォルダ**に入れます。古いフォルダから作品と設定を
**コピー**し（移動はしません）、新しい版で確かめるまで古いフォルダは残します。

> **確認したこと:** Mac（Apple Silicon）で、公開版 v1.0.0 で作った確認用のデータ（作品 5 件、プロジェクト、物語、SSD-1B）を
> v1.1.0-rc.10 へこの手順で移し、すべて残ることを確かめました。WSL2 と、量の多い実データでは確かめていません。
> v1.0.0 から v1.1.0 の間で、ジョブの DB を扱うコード（`core/storage/repositories/`）は変わっていません。
> 自動テストが確かめているのは、v1.0 より前の形式（main の `55c4127`）のデータを今の版で読めることだけです
> （`tests/test_persistence_upgrade.py`）。v1.1.0 で開いたデータを v1.0.0 で開けるかは確かめていません。
> だから古いフォルダのデータには触らず、コピーで移します。

> **v1.1.0 より後の版へ移すとき**は、この手作業の代わりに、新しい版の「準備」画面か
> `scripts/manage_studio.py import` で取り込めます。手順は [manage-studio.md](manage-studio.md) にあります。

## 何をコピーするか

| コピーするもの | 中身 |
|---|---|
| `data/` | ジョブの記録（`jobs.db` と `jobs.db-wal`・`jobs.db-shm`）、作品の情報（`assets/`）、プロジェクト、物語、設定集、バッチ、評価など |
| `outputs/` | 作品のファイル（`images/`、`audio/`、`text/`、`videos/`、`models3d/`）と書き出し（`exports/`） |
| `.env` | ポートや場所の設定（作っていた場合だけ） |
| モデルの重みのフォルダ | 下の表のフォルダだけ。ダウンロードし直さずに済みます |
| `models/loras/` | 自分で置いた LoRA（置いていた場合だけ） |

`data/` と `outputs/` は**必ず両方を、同じ形のまま**コピーします。作品のファイルの場所は、
`data/` の中に Studio フォルダからの相対パス（例: `outputs/images/<id>.png`）で記録されています
（`.env` の場所が `./` で始まる相対パスのとき）。

### コピーしないもの

- **`models/` フォルダをまるごとコピーしないでください。** `models/manifests/`（モデルの一覧）が
  v1.0.0 のものに戻り、画面の「ダウンロード…」が出なくなります。FLUX.1-dev などの v1.1.0 で
  増えたモデルも一覧から消えます。重みは下の表のフォルダだけをコピーします。
- `models/video/learned-runtime/` はコピーしません。中の `runtime.py` は Studio の一部で、v1.1.0 で
  変わっています。
- `models/image/anime-sdxl/` はコピーしません。v1.0.0 の `scripts/setup_anime_sdxl.py` が入れたものは
  SDXL ではなく、Anime SDXL として使えません。v1.1.0 の画面の「ダウンロード…」から取り直してください。
- `models/manifests/` を自分で書き換えていた場合（kokoro やローカル LLM を有効にしたなど）は、
  フォルダをコピーせず、新しい版の同じファイルに同じ変更を手で入れ直します。
- `venv/` と `apps/web/node_modules/` はコピーしません。新しいフォルダで作り直します。

### コピーしてよい重みのフォルダ

置き場所はモデルごとに決まっています（各モデルの manifest の `local_path`）。`.env` の
`MODELS_ROOT` を変えても重みの場所は変わりません（変わるのは manifest の場所だけです）。

| 種類 | フォルダ |
|---|---|
| 画像 | `models/image/ssd-1b`、`models/image/sdxl` |
| 音楽 | `models/audio/musicgen-small`、`models/audio/musicgen-melody`、`models/audio/musicgen-medium`、`models/audio/musicgen-long-form` |
| 動画 | `models/video/cogvideox-2b` |
| 文章・音声（試験的） | `models/text/qwen-writer`、`models/audio/kokoro-tts` |

重みのフォルダに、出どころの分からないファイル（特に `.py`）を足していないかも確かめてください。
理由は [README の注意](../../README.md#手元のモデルを置くときの注意) にあります。


## 手順

コマンドは Mac のターミナル（WSL2 では Ubuntu の端末）で実行します。Mac では rc.10 で通しました。
WSL2 では未確認です。

### 1. 古い Studio を止める

まず、動いているジョブがないことを確かめます（`PORT` は古い版の `.env` の `API_PORT`。既定は 8000）。

```bash
PORT=8000
curl -s "http://127.0.0.1:$PORT/jobs" | python3 -c '
import json, sys
busy = [j["id"] for j in json.load(sys.stdin)
        if j["status"] in ("queued", "preparing", "running", "postprocessing", "cancel_requested")]
print("動いているジョブ:", busy if busy else "なし")'
```

「なし」と出たら、`run_studio.sh` を動かしているターミナルで `Ctrl + C` を押して止めます。
動いているジョブがあれば、終わるのを待つか画面で中断してから止めます。止まったことを確かめます。

```bash
curl -s "http://127.0.0.1:$PORT/health" || echo "止まっています"
```

### 2. 新しい版を別のフォルダに入れる（まだ起動しない）

[install-from-artifact.md](install-from-artifact.md) の手順 1〜3（照合、展開、`pip install`）だけを行います。
**手順 4 の起動はまだしません。** 先に起動すると、新しいフォルダに空の `data/` ができます。

### 3. コピーする

```bash
OLD="$HOME/creative-ai-studio-v1.0.0"   # 古いフォルダ。自分の場所に書き換える
NEW="$HOME/creative-ai-studio-v1.1.0"   # 新しいフォルダ。自分の場所に書き換える

# 両方が Studio のフォルダか確かめる（どちらかで「止めてください」が出たら、パスを直す）
for d in "$OLD" "$NEW"; do
  test -f "$d/scripts/run_studio.sh" && echo "OK: $d" || echo "止めてください: $d"
done

# 新しいフォルダにすでに data / outputs があれば、消さずに横へ移す
for d in data outputs; do
  [ -e "$NEW/$d" ] && mv "$NEW/$d" "$NEW/$d.unused-$(date +%Y%m%d-%H%M)"
done

# 作品と設定（cp なので、古いフォルダはそのまま残る）
cp -a "$OLD/data" "$OLD/outputs" "$NEW"/
[ -f "$OLD/.env" ] && cp -a "$OLD/.env" "$NEW"/

# 重みのフォルダ（あるものだけ）と、自分の LoRA
for m in image/ssd-1b image/sdxl \
         audio/musicgen-small audio/musicgen-melody audio/musicgen-medium audio/musicgen-long-form \
         video/cogvideox-2b text/qwen-writer audio/kokoro-tts loras; do
  if [ -d "$OLD/models/$m" ]; then
    mkdir -p "$NEW/models/$(dirname "$m")"
    cp -a "$OLD/models/$m" "$NEW/models/$(dirname "$m")"/
  fi
done

du -sh "$NEW/data" "$NEW/outputs"
```

重みは数 GB〜数十 GB あるので、コピーに時間がかかり、同じだけ空き容量が要ります。
空きが足りないときは、重みはコピーせず、新しい版の画面からダウンロードし直してください。

### 4. `.env` を確かめる

```bash
cd "$NEW"
grep -E '^(DB_PATH|OUTPUT_[A-Z0-9_]+|MODELS_[A-Z0-9_]+|LORA_ROOT|QUALITY_SEMANTIC_CACHE_DIR)=' .env
```

- 値は `./data/jobs.db` や `./outputs` のように `./` で始まっていれば、そのままで大丈夫です。
- `/` で始まる絶対パスが古いフォルダを指していたら、`./` で始まる形に直します。直さないと、
  新しい版が古いフォルダの作品を読み書きします。
- 絶対パスで別の場所（外付けのディスクなど）を使っていた場合は、この手順の対象外です（未確認）。
  作品の記録にもその絶対パスが入っているため、その場所はそのまま残してください。
- `MODELS_ROOT` と `MODELS_MANIFEST_ROOT` は `./models` と `./models/manifests` にします。古い
  フォルダを指していると、v1.0.0 のモデル一覧が使われます。
- v1.1.0 で増えた設定（`API_ALLOWED_HOSTS`、`STORYBOARD_FONT_PATH`、`LOCAL_PROMPT_LLM_URL`）は、
  書いていなければ既定の動きになります。必要なら `.env.example` を見て足します。

### 5. 新しい Studio を起動する

```bash
cd "$NEW"
./scripts/run_studio.sh
```

### 6. 確かめる

```bash
PORT=8000                                   # 新しい版の .env の API_PORT
curl -s "http://127.0.0.1:$PORT/version"   # "release_tag":"v1.1.0" になっている
```

- ライブラリに前の作品が並び、古い画像・動画を開ける
- プロジェクトと物語が残っている
- 「準備」画面で、コピーしたモデルが「使える」になっている
- 新しく 1 つ作って、ライブラリに増える

### 7. 古いフォルダは残す

新しい版で困ったら、新しい Studio を止め、古いフォルダで `./scripts/run_studio.sh` を起動すれば
元に戻ります。古いフォルダのデータはコピー元のままなので、v1.1.0 で作った作品はそちらにはありません。
古いフォルダを消すのは、しばらく使って問題がないと分かってからにしてください。
