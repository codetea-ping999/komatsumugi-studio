# 更新・引っ越し・アンインストール

配布物（`creative-ai-studio-v<版>.tar.gz`）で入れた Studio を、作品を残したまま新しい版へ
更新したり、別の PC へ移したり、消したりする方法です。**v1.1.0 より後の版**に入っています。

- 更新とアンインストールは、Studio を止めてからターミナルで実行します。
- 引っ越し（取り込みと、まとめ）は、「準備」画面の「更新・引っ越し・アンインストール」でもできます。
  この欄は、API を動かしているパソコンで開いたときだけ出ます。

> **確認したこと:** Linux で、配布物と同じ形のフォルダを使って通しました。
> Mac と WSL2、量の多い実データでは、まだ確かめていません。

コマンドは Studio のフォルダで実行します。`--help` で使い方が出ます。

```bash
cd ~/creative-ai-studio-v<版>
./venv/bin/python scripts/manage_studio.py --help
```

## v1.1.0 以前から更新する

v1.1.0 と v1.0.0 には更新の機能がありません。新しい版を
[install-from-artifact.md](install-from-artifact.md) の手順 1〜3 で**別のフォルダ**に入れ、
古い Studio を止めてから、新しいフォルダで取り込みます。

```bash
cd ~/creative-ai-studio-v<新しい版>
./venv/bin/python scripts/manage_studio.py import ~/creative-ai-studio-v1.1.0 --with-models
```

`--with-models` を外すと、モデルはコピーしません（数 GB〜数十 GB あります。画面の
「ダウンロード…」で取り直せます）。

## 更新する

```bash
./venv/bin/python scripts/manage_studio.py check    # 新しい版があるか見るだけ
./venv/bin/python scripts/manage_studio.py update
```

`update` は次の順に進みます。途中で失敗しても、いまのフォルダは変わりません。

1. GitHub から最新の正式版を取得し、`SHA256SUMS` と照合する
2. いまのフォルダの隣に、新しいフォルダとして展開する
3. 新しいフォルダに Python 環境を作る（数分かかります）
4. 作品・設定・モデルを新しいフォルダへ**コピー**する（`--skip-models` でモデルを除く）

終わったら新しいフォルダの `./scripts/run_studio.sh` で起動します。作品を確かめるまで、
古いフォルダは残してください。

GitHub に接続するのは、この 2 つのコマンドか、画面の「新しい版を確認」を押したときだけです。
git で取得したフォルダでは使えません。`git pull` で更新してください。

## 別の PC へ移す

1. 移す側の「準備」画面の「別の PC へ移す」で、外付けディスクなどを選んで
   「引っ越し用フォルダを作る」を押す。コマンドなら次のとおりです。

   ```bash
   ./venv/bin/python scripts/manage_studio.py pack /Volumes/USB      # --with-models でモデルも
   ```

2. できたフォルダを、まるごと移す先へ運ぶ。
3. 移す先の Studio の「準備」画面の「前の Studio・別の PC から取り込む」で、そのフォルダを選ぶ。

   ```bash
   ./venv/bin/python scripts/manage_studio.py import /Volumes/USB/<できたフォルダ>
   ```

Windows（WSL2）で作った作品を Mac で開く、などの行き来もできるように、記録の中の場所は
取り込む側に合わせて書き換えます。WSL2 では画面からフォルダを選べないので、場所を入力してください。

## 取り込みで移るもの・移らないもの

| | |
|---|---|
| 移る | 作品とその記録、プロジェクト、物語、設定集、バッチ、評価、書き出し、自分の LoRA、設定（`.env`） |
| 選べる | モデル（`--with-models`、画面ではチェック） |
| 移らない | 終わっていない生成、テーマや言語（ブラウザに保存されています）、保存場所と公開範囲の設定（`DB_PATH`、`API_HOST` など） |

- 取り込み元は読むだけで、何も変えません。
- いまの Studio にある作品や、変えてある設定は上書きしません。同じフォルダをもう一度取り込んでも増えません。
- 途中で失敗したり中止したりすると、そこまでにコピーしたものを消して元に戻します。
- 設定を書き換える前の `.env` は、`.env.before-import-<日時>` に残ります。設定は起動し直すと使われます。
- 引っ越し用フォルダには、API キーなどの秘密の値を入れません。移した先で入れ直してください。
- 新しい版で作った作品は、古い版には取り込めません。

## アンインストール

```bash
./venv/bin/python scripts/manage_studio.py uninstall
```

消すものと残すものを表示し、確認してから消します。

- 作品と設定は、隣の `creative-ai-studio-works-<日時>/` に残します。あとで入れ直した Studio から
  そのまま取り込めます。設定には API キーなども含まれるので、人に渡さないでください。
- Studio 本体、Python 環境、モデルを消します。モデルも残すには `--keep-models` を付けます。
- 作品も消すには `--delete-works` を付けます。確認のためフォルダ名の入力が要ります。元には戻せません。
- 自分で置いた、Studio のものではないファイルは消しません。その場合はフォルダも残ります。
- git で取得したフォルダでは使えません。

Hugging Face のキャッシュ（`~/.cache/huggingface`）と、別に入れた VOICEVOX や Ollama は消しません。
