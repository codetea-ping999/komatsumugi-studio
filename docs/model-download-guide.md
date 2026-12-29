# Model Download Guide

このドキュメントは、ローカルモデルの配置方法と manifest の書き方を整理するものです。

重要:

- `diffusers_image_loader` は実ランタイムをロードします。
- 生成に使うにはモデル一式が `local_path` に揃っている必要があります。
- `GET /models` 自体は manifest を読むだけで、モデル本体はロードしません。

## 現在の標準構成

```text
models/
├─ audio/
│  ├─ musicgen-small/
│  └─ musicgen-long-form/
├─ image/
│  ├─ sdxl/
│  └─ anime-sdxl/
├─ text/
│  ├─ template-writer/      # weight なし。README だけの雛形 runtime
│  └─ qwen-writer/          # 任意。GGUF を 1 ファイル置く
├─ video/
│  ├─ procedural/
│  ├─ learned-runtime/
│  └─ cogvideox-2b/
├─ loras/
│  └─ my-character.safetensors
└─ manifests/
   ├─ audio/
   │  └─ musicgen-small.json
   ├─ image/
   │  ├─ sdxl-local.json
   │  └─ anime-sdxl-local.json
   ├─ text/
   │  ├─ template-writer-local.json
   │  ├─ qwen-writer-local.json
   │  └─ local-endpoint.json
   └─ video/
      └─ storyboard-local.json
```

既定 image manifest は [sdxl-local.json](../models/manifests/image/sdxl-local.json) です。
既定 audio manifest は [musicgen-small.json](../models/manifests/audio/musicgen-small.json) です。
アニメ向け checkpoint 用 manifest は [anime-sdxl-local.json](../models/manifests/image/anime-sdxl-local.json) です。
既定 video manifest は [storyboard-local.json](../models/manifests/video/storyboard-local.json) です。

## ダウンロード先

標準では SDXL のローカル配置先を `./models/image/sdxl` としています。
MusicGen Small は `./models/audio/musicgen-small` を想定しています。
AudioCraft の長尺 MusicGen は `./models/audio/musicgen-long-form` を想定しています。
アニメ向け checkpoint は `./models/image/anime-sdxl`、LoRA は `./models/loras/...` を想定しています。
Storyboard video runtime は `./models/video/procedural` を想定しています。
CogVideoX-2B weightは `./models/video/cogvideox-2b` を想定しています。
text（ストーリー執筆）の GGUF は `./models/text/<model>/` を想定しています。

### text モデルは任意です

既定の `template-writer` は weight を持たない決定的な雛形 runtime なので、
何もダウンロードしなくても logline から scene list までの執筆フローが動きます。
実 LLM に切り替える手順は次のとおりです。

1. GGUF を `./models/text/qwen-writer/` に 1 ファイル置く
   （複数置く場合は manifest の `default_params.model_file` で選ぶ）
2. `pip install llama-cpp-python`
   （Apple silicon は `CMAKE_ARGS="-DGGML_METAL=on" pip install --no-cache-dir llama-cpp-python`）
3. `models/manifests/text/qwen-writer-local.json` の `enabled` を `true` にする

Ollama / LM Studio / vLLM をすでに動かしている場合は、weight を置かずに
`models/manifests/text/local-endpoint.json` を使う方法もあります。

1. `default_params.model_name` のモデルを用意する（Ollama の初期設定なら `ollama pull qwen3:14b`）
2. `local-endpoint.json` の `enabled` と `is_default` を `true` にする
3. `template-writer-local.json` の `is_default` を `false` にして、Studio を再起動する

ストーリー画面は既定の text モデルで書くため、手順 3 も必要です。endpoint が動いていないときや、
モデルが endpoint にないときは、準備画面に理由が出ます。
既定では loopback host のみ許可されます（`ALLOW_REMOTE_TEXT_ENDPOINTS` 参照）。

## ダウンロード方法

### 準備画面からダウンロードする

Studio の **準備** 画面では、まだ使えないモデルがカードで並びます。配布元が決まっているモデルには
**「ダウンロード…」** ボタンがあります。

1. 「ダウンロード…」を押すと、配布元、利用条件、おおよそのサイズ、配置先が表示されます
2. 利用条件を読んで「利用条件を読み、同意します」にチェックを入れると、「同意してダウンロード」を押せます
3. ダウンロード中は進み具合が表示され、「ダウンロードを中止」で止められます。止めると途中のファイルは削除されます
4. ダウンロードが終わると、「手元のモデルを配置…」と同じ確認と置き換えを通って配置されます。
   ファイルが揃わなかった場合は配置せず、もとのファイルもそのまま残ります

ダウンロードは一度に 1 つです。準備画面を離れても API 側で続き、戻ると進み具合が表示されます。
API を止めると途中のファイルは次の起動時に削除されます。

ダウンロードできるのは、manifest の `download` に書かれた Hugging Face のリポジトリの、
固定したコミットの、`allow_patterns` に合うファイルだけです。`safetensors` と設定ファイルだけを
取得し、読み込み時にコードを実行できる形式（`.bin` / `.pt` / `.ckpt` など）は取得しません。
そのため `.bin` でしか配られていないモデル（MusicGen Medium / Large）には「ダウンロード…」は出ず、
「取得先を開く」と「手元のモデルを配置…」を使います。

| モデル | 目安 | 利用条件 |
|---|---|---|
| SSD-1B | 約 4.2 GiB | Apache-2.0 |
| SDXL Base 1.0（fp16） | 約 6.5 GiB | CreativeML Open RAIL++-M |
| Anime SDXL（Animagine XL 4.0） | 約 6.5 GiB | CreativeML Open RAIL++-M |
| CogVideoX-2B | 約 12.8 GiB | Apache-2.0 |
| Wan 2.2 5B（NVIDIA の GPU が必要） | 約 31.9 GiB | Apache-2.0 |
| MusicGen Small | 約 2.2 GiB | CC BY-NC 4.0（商用利用不可） |
| MusicGen Melody | 約 5.8 GiB | CC BY-NC 4.0（商用利用不可） |
| FLUX.1 [dev] | 約 31.4 GiB | FLUX.1 [dev] Non-Commercial License（商用利用不可） |

FLUX.1 [dev] は配布元での同意が必要です。先に
[配布元のページ](https://huggingface.co/black-forest-labs/FLUX.1-dev) で利用条件に同意し、
この端末で `hf auth login` を実行してからダウンロードしてください。

### まとめて取得するスクリプト

`learned-video` (CogVideoX-2B) と `musicgen-small` の weight は
`scripts/download_models.py` でまとめて取得できます。空き容量を先に確認し、
取得後に対象 manifest の readiness を検証します。

```bash
make download-models                                        # 両方（約 15.1GiB）
./venv/bin/python scripts/download_models.py --only audio   # MusicGen Small だけ（約 2.2GiB）
./venv/bin/python scripts/download_models.py --only video   # CogVideoX-2B だけ（約 12.8GiB）
./venv/bin/python scripts/download_models.py --dry-run      # 実行されるコマンドの確認だけ
./venv/bin/python scripts/download_models.py --with-long-form  # optional な長尺 MusicGen 用資材も配置
```

保存先は manifest の `local_path` / `pipeline_path` から解決するので、`MODELS_ROOT` や
`MODELS_MANIFEST_ROOT` で配置を移した環境でも、その環境の manifest が指すディレクトリへ
取得します。空き容量の確認は、すでに取得済みのファイル分を差し引いた残りに対して行うため、
中断した取得を同じコマンドで再開できます。取得後の readiness 確認は、選んだ manifest だけを
`core/model_readiness.py` で評価します。

### すでにダウンロードしたモデルを配置する

別の場所にあるモデルのフォルダ（ブラウザや他のツールで取得したもの）は、Studio から選んで
配置できます。モデルが無いときに画像・音声・動画のモデル選択の下に出る案内カードに、
配置先と **「手元のモデルを配置…」** ボタンがあります。

1. ボタンを押すと、Mac は Finder、Windows はエクスプローラーのフォルダ選択が開きます
   （Linux は `zenity` か `kdialog` が必要です）。Mac では、ブラウザの手前にフォルダ選択の
   ウィンドウが出ます。選んでいる間、カードには
   「フォルダ選択の画面で…」と表示されます。見当たらない場合は、ほかのウィンドウの後ろや Dock を
   確認してください。フォルダを選ぶと、表示が「コピーして確認しています…」に変わります
2. モデルのフォルダを選びます。親フォルダを選んでも、2 階層下までは完全なモデルを探します
3. Studio が必要なファイルが揃っているか確認し、配置先の隣の一時フォルダへコピーしてから
   移動します。揃っていないフォルダは何もコピーしません。大きなモデルは数分かかります
4. 配置先にすでにファイルがある場合は確認が出ます。「置き換えて配置」を選ぶと、既存のファイルは
   `<名前>.replaced-<日時>` に移るだけで削除されません。リポジトリに含まれている `README.md` や
   `model_index.json` は移さず、そのまま残します

信頼できる配布元から入手したモデルだけを配置してください。テンプレートや手続き型のように
確認できるファイルがないモデルには、このボタンは出ません。

> **注意:** 出どころの分からないモデルのフォルダは置かないでください。v1.1.0 が使う Diffusers 0.37 は、
> モデルのフォルダに入っている Python のコードを実行することがあります（CVE-2026-44513。0.38.0 より前の版が対象）。
> 「手元のモデルを配置…」はフォルダの中の `.py` ファイルをコピーしませんが、下の `hf download` や `git clone`、
> `models/` への手でのコピーにはこの確認がありません。中に `.py` ファイルがないかを確かめてください。
> 画面の「ダウンロード…」は、決まった配布元の決まった版だけを取得します。

macOS のフォルダ選択はほかのアプリを操作しないため、オートメーションの許可は必要ありません。
フォルダ選択は 10 分まで開いたままに
できます。それを過ぎると閉じて「時間切れになりました」と表示されるので、もう一度押してください。

フォルダ選択は API を動かしているマシンで開きます。API を別のマシンで動かしている場合は
使えません（ループバック以外からは `403`）。その場合は上のスクリプトか CLI で取得してください。
手順は [`POST /models/{model_id}/install`](api-contract.md#post-modelsmodel_idinstall) にもあります。

### Hugging Face CLI を使う例

事前に Hugging Face へログインします。

```bash
pip install "huggingface_hub[cli]"
hf auth login
```

CLI 名に注意してください。`huggingface_hub` v1.0 で `huggingface-cli` は `hf` へ
統合され、`--local-dir-use-symlinks` は削除されました。このドキュメントは新しい
`hf` 前提で書いています。`./venv/bin/hf version` が通らない古い環境では、
`hf download` を `huggingface-cli download ... --local-dir-use-symlinks False`
に読み替えてください。`scripts/download_models.py` はどちらの CLI でも動きます（新 CLI は `--exclude` を繰り返し、旧 CLI は 1 つの `--exclude` にまとめる、という差も吸収します）。

モデルを配置します。

```bash
hf download stabilityai/stable-diffusion-xl-base-1.0 \
  --local-dir ./models/image/sdxl
```

### Git LFS を使う例

```bash
git lfs install
git clone https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0 ./models/image/sdxl
```

### MusicGen Small を配置する例

```bash
hf download facebook/musicgen-small \
  --local-dir ./models/audio/musicgen-small
```

### ACE Music V1 Flash をつなぐ例

Studio は Flash のインストールや重みの取得をしません。公式の手順（<https://acemusic.ai>）で用意し、
`./vendors/ace-music-flash/local-runtime.json` に場所を書きます。書き方は
[model-system.md](model-system.md) の「ACE Music V1 Flash Runtime Contract」を参照してください。

- `models_root` には `lm/`（BF16）、`dit/`、`decoder/` が必要です
- 重みは ACE Music v1 Flash Community License です。使う前に条件を確認してください。Flash を使う製品を
  他の人に提供する場合は「ACE Music」の表示とリンクが必要で、音楽生成サービスには別の契約が必要です

### Stable Audio 3 Medium をつなぐ例

1. <https://huggingface.co/stabilityai/stable-audio-3-medium> で規約に同意し、`hf auth login` を済ませます
2. weight（約 10.4GB）を取得します。読み込みに時間がかかるため、SSD を勧めます

```bash
hf download stabilityai/stable-audio-3-medium --local-dir /path/to/stable-audio-3-medium
```

3. 専用の Python 環境（3.10〜3.12）に
   [公式コード](https://github.com/Stability-AI/stable-audio-3) と CUDA 版の torch 2.7.1 を入れます
4. `./vendors/stable-audio-3/local-runtime.json` に場所を書きます。書き方は
   [model-system.md](model-system.md) の「Stable Audio 3 Runtime Contract」を参照してください

weight は Stability AI Community License と Gemma Terms of Use です。商用で使う場合は Stability AI への
登録が必要で、年間売上が 100 万米ドルを超える場合は別の契約が必要です。このモデルを使う製品を他の人に
提供する場合は「Powered by Stability AI」の表示などが必要です。使う前に条件を確認してください。

### MusicGen long-form を配置する例

長尺モデルは optional です。通常の Transformers checkpoint に加えて、
AudioCraft 形式の `state_dict.bin` / `compression_state_dict.bin` と、完全に
ローカルな `t5-base` encoder/tokenizer を必要とします。

```bash
mkdir -p ./models/audio/musicgen-long-form
cp ./models/audio/musicgen-small/state_dict.bin \
  ./models/audio/musicgen-long-form/state_dict.bin
cp ./models/audio/musicgen-small/compression_state_dict.bin \
  ./models/audio/musicgen-long-form/compression_state_dict.bin

hf download google-t5/t5-base \
  --local-dir ./models/audio/musicgen-long-form/t5-base
```

既存 checkpoint を重複コピーしたくない開発環境では、2つの `.bin` を
`musicgen-small` からの symlink にしても構いません。weight と symlink は
`.gitignore` 対象です。

現在の PyTorch 環境を維持して optional runtime を追加する場合は、次の構成を使います。
AudioCraft 本体の依存 pin は古い PyTorch を要求するため、まず本体だけを入れ、
必要な runtime package を現行環境へ追加します。

```bash
./venv/bin/pip install --no-deps audiocraft==1.3.0
./venv/bin/pip install \
  av soundfile einops flashy hydra-core hydra-colorlog julius num2words \
  "spacy>=3.6.1" librosa torchmetrics encodec demucs
```

Apple Silicon では xformers を必要としません。ローダーは AudioCraft checkpoint を
PyTorch attention 互換でロードします。通常は安全な CPU を選択し、検証済み環境で
MPS を明示する場合だけ `AUDIOCRAFT_DEVICE=mps` を設定します。

```bash
curl "http://127.0.0.1:8000/models?media_type=audio"
```

`musicgen-long-form` が `is_available=true` なら、dependency、AudioCraft checkpoint、
local T5 の readiness check を通過しています。不足時は `availability_message` に
dependency または相対ファイル名が表示されます。

### Storyboard video runtime

動画は現時点では heavyweight checkpoint を必須にしていません。
`storyboard-video` は `./models/video/procedural` が存在すれば利用可能で、
ローカルで storyboard gif を生成します。

### CogVideoX-2B learned video runtime

CogVideoXはoptionalです。Diffusers形式のweightを次の場所へ配置します。

```bash
hf download THUDM/CogVideoX-2b \
  --local-dir ./models/video/cogvideox-2b
```

`model_index.json`はリポジトリに含まれますが、それだけではavailableになりません。
`model_index.json`が列挙するcomponent (`scheduler`、`text_encoder`、`tokenizer`、
`transformer`、`vae`) の設定と各weightが揃うと`GET /models?media_type=video`が
`runtime_status=ready`、`is_available=true`を返します。
不足時は`availability_message`が不足ファイルを列挙します。生成確認は明示的に実行します。

```bash
make cogvideox-smoke
```

標準条件は720x480、49 frames、8 fps、20 steps、MP4です。MPSを優先し、
未対応operationが発生した場合だけ同じpipelineをCPUへ移して1回再試行します。
CogVideoX の推論中 step callback は接続済みです（#209）。ロードされた pipeline が
`callback_on_step_end` を受け付ける場合、running job の cancel は次の denoising step
境界で反映されます。受け付けないカスタム entrypoint（`renderer`/`pipeline`）を使う場合は、
生成処理の前後の境界での反映に留まります。Diffusers image job も step 単位の協調 cancel に
対応しています。

### Wan 2.2 5B（文章から動画、NVIDIA の GPU が必要）

「準備」画面から `models/video/wan2.2-ti2v-5b` に取得します。NVIDIA の GPU と CUDA 版の PyTorch がない
端末（Mac を含む）では、使えない理由だけを表示し、ダウンロードは出しません。

```bash
make wan-smoke   # ゆっくりした海の動画を 1 本作り、時間と GPU メモリの最大値を表示する
```

標準は 832x480、24 fps、3 秒（73 フレーム）、30 steps、MP4 です。幅と高さは 32 の倍数、長さは
121 フレーム（24 fps で約 5 秒）までです。文章を読む部分と動画を作る部分を交互に GPU へ載せるため、
本体メモリも約 24GB 使います。速度と必要メモリは、まだ実機で確かめていません。画像からの動画には
まだ対応していません。

### Semantic judge model

semantic judge は生成モデルとは別の評価用 model です。
既定では image / video frame に CLIP、audio に CLAP を使います。
`QUALITY_SEMANTIC_LOCAL_ONLY=true` の運用では、事前に local path へ配置してから path override を設定してください。

```bash
hf download openai/clip-vit-base-patch32 \
  --local-dir ./models/judges/clip-vit-base-patch32

hf download laion/clap-htsat-unfused \
  --local-dir ./models/judges/clap-htsat-unfused
```

`.env` の例:

```dotenv
QUALITY_ENABLE_SEMANTIC_JUDGE=true
QUALITY_SEMANTIC_LOCAL_ONLY=true
QUALITY_SEMANTIC_CACHE_DIR=./data/semantic-cache
QUALITY_SEMANTIC_IMAGE_MODEL_PATH=./models/judges/clip-vit-base-patch32
QUALITY_SEMANTIC_AUDIO_MODEL_PATH=./models/judges/clap-htsat-unfused
QUALITY_SEMANTIC_VIDEO_MODEL_PATH=./models/judges/clip-vit-base-patch32
QUALITY_SEMANTIC_VIDEO_BACKEND=image_frames
QUALITY_SEMANTIC_VIDEO_SAMPLE_FRAMES=3
```

video は現状 `image_frames` backend です。gif から数 frame を抽出し、image judge の平均として semantic alignment を算出します。

## manifest の考え方

manifest は「モデルの宣言情報」です。実体ファイルの場所と API 公開 ID を分けて管理します。

```json
{
  "id": "sdxl-local",
  "public_id": "sdxl",
  "display_name": "SDXL Local",
  "media_type": "image",
  "task_type": "text-to-image",
  "provider": "local",
  "runtime": "diffusers",
  "local_path": "./models/image/sdxl",
  "loader": "diffusers_image_loader",
  "dtype": "float16",
  "default_params": {
    "width": 1024,
    "height": 1024,
    "steps": 30,
    "guidance_scale": 7.5
  },
  "aliases": ["sdxl-local"],
  "tags": ["image", "base"],
  "is_default": true,
  "enabled": true
}
```

## 別モデルを追加する流れ

1. モデル本体を `models/image/<model-name>` へ配置する
2. `models/manifests/image/<model-name>.json` を追加する
3. `public_id` を API/UI で使う ID にする
4. `is_default` を切り替える
5. `curl http://127.0.0.1:8000/models` で認識を確認する
6. 準備画面からダウンロードできるようにする場合は、manifest に `download` を書く

```json
"download": {
  "source": "huggingface",
  "repo_id": "owner/model",
  "revision": "<40 桁のコミットハッシュ>",
  "allow_patterns": ["model_index.json", "*/config.json", "unet/diffusion_pytorch_model.fp16.safetensors"],
  "approx_size_bytes": 4468829801,
  "license_name": "Apache-2.0",
  "license_url": "https://www.apache.org/licenses/LICENSE-2.0",
  "commercial_use": true,
  "requires_login": false
}
```

`revision` はブランチ名ではなくコミットハッシュにします。`allow_patterns` に `.bin` などを含めると
manifest の読み込みで拒否されます。`approx_size_bytes` は表示用の目安で、実際のサイズは
ダウンロード前に配布元から取得し、空き容量（サイズの 2 倍 + 1 GiB）を確認します。

audio 用の確認:

```bash
curl "http://127.0.0.1:8000/models?media_type=audio"
```

video 用の確認:

```bash
curl "http://127.0.0.1:8000/models?media_type=video"
```

## アニメ checkpoint と LoRA

推奨フロー:

1. 「準備」画面の Anime SDXL で「ダウンロード…」を押す（Animagine XL 4.0、約 6.5 GiB、ログイン不要）。
   別の SDXL 系アニメモデルを使うときは、Diffusers 形式の一式を `models/image/anime-sdxl` に配置する
2. LoRA を `models/loras/<name>.safetensors` か `models/loras/<name>/` に置く
3. Web UI で `Model` を選ぶ
4. 必要な場合だけ `LoRA Path` と `LoRA Scale` を入れる
5. prompt は長文説明より、髪色・目の色・髪飾り・衣装のような特徴語に寄せる

API 例:

```json
{
  "prompt": "anime style, original character, solo, short silver hair, green eyes, star hair clip, navy coat, white scarf, snowy street at night",
  "negative_prompt": "bad anatomy, extra fingers, missing hair clip, text, watermark",
  "model_id": "anime-sdxl",
  "params": {
    "width": 1024,
    "height": 1024,
    "steps": 28,
    "guidance_scale": 6.5,
    "lora_path": "./models/loras/my-character.safetensors",
    "lora_scale": 0.8
  }
}
```

## 確認ポイント

### manifest だけ確認

```bash
curl http://127.0.0.1:8000/models
```

### loader 側のパス解決を含めて確認

```bash
python3 -m unittest tests.test_model_system
```

## 現状の制約

- LoRA は現状 1 リクエストにつき 1 本を想定しています
- 未配置の checkpoint や MusicGen モデルは `/models` には出ますが `is_available: false` になります
- `model_index.json`や`config.json`だけを置いた状態も`is_available: false`です。weight本体が揃って初めて`ready`になります
- `storyboard-video` は procedural runtime なので追加ダウンロード不要です
- `learned-video` はadapterと`model_index.json`だけではavailableにならず、CogVideoX-2Bのcomponent設定とweight一式が必要です
- 判定ルールは `core/model_readiness.py` に集約され、`/models`・loader・`scripts/check_local_setup.py`・`make cogvideox-smoke` が同じ結果を返します
- モデルダウンロード管理 UI はまだありません
- semantic judge model は生成 model とは別管理で、初回 scoring 時に必要です
- `template-writer` は weight 不要のため常に available です。文章の質を上げるには GGUF 配置が必要です
- text の endpoint loader は既定で loopback のみを許可し、API key は環境変数からのみ解決します

次の実装候補は [next-tasks.md](../docs/next-tasks.md) にまとめています。
