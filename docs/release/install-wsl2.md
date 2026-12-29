# Windows の WSL2 に配布物を入れる（試験的）

Windows では、WSL2 の Ubuntu の中で Studio を動かします。v1.1.0 では**試験的**
（動作を約束しない）な扱いです。Windows への直接の導入は対象外です。

> **確認の範囲:** 最後の候補版 v1.1.0-rc.10 を、Windows 機 1 台で確かめました（HP OMEN 30L、メモリ 64GB、
> RTX 3090 24GB、Windows 11 Pro 26H2、WSL 3.0.5、Ubuntu 24.04.5、NVIDIA ドライバ 610.88）。
> 導入はコマンドをまとめて実行し、Ubuntu のユーザーもこの手順とは別の方法で作りました。
> **このページのとおりに手で入力した導入は、まだ確かめていません。** 公開版 v1.1.0 での画像と音楽の生成も
> 未確認です。結果が違ったら、出たメッセージをそのまま記録してください。

## 前提

- NVIDIA のグラフィックボードを積んだ Windows 11 の PC。グラフィックボードのない PC（ノート PC を含む）は
  対象外です。AMD と Intel のグラフィックボードは検証していません
- メモリ 32GB 以上、GPU メモリ 16GB 以上、空き容量 30GB 以上が目安です（SSD-1B と MusicGen Small を使う場合。
  この最小構成では未検証）。確認した PC では、画像の生成中に GPU メモリを最大約 12.8GB 使いました
  （画面表示などの約 1GB を含む）
- CUDA は PyTorch 2.10.0 と一緒に入る 12.8 を使います。CUDA Toolkit を別に入れる必要はありません

## 1. WSL2 と Ubuntu を入れる（Windows 側）

PowerShell を「管理者として実行」で開き、次を実行します。終わったら Windows を再起動します。

```powershell
wsl --install -d Ubuntu-24.04
```

`wsl --install` が「致命的なエラーです」などで止まり、再起動しても同じときは、Microsoft が配布する
WSL の MSI（[microsoft/WSL の Releases](https://github.com/microsoft/WSL/releases) で「Latest」と付いた版の、名前が `x64.msi` で終わるもの）を
入れてから、上のコマンドをもう一度実行してください。確認した PC では 2 回止まり、MSI を入れると進みました。

再起動後に Ubuntu が開くので、Linux 用のユーザー名とパスワードを決めます。
この入力が終わるまで、ほかの `wsl` コマンドは応答しません。先に入力を済ませてください。

WSL2 で動いているかを PowerShell で確かめます（`VERSION` が `2`）。

```powershell
wsl -l -v
```

Ubuntu 24.04 を選ぶのは、Python 3.12 が標準で入っているためです。

## 2. NVIDIA のドライバを入れる（Windows 側だけ）

NVIDIA のドライバは **Windows 側にだけ**入れます。572.61 以上が目安です。
WSL2 の中の Ubuntu には、NVIDIA の表示用ドライバを入れないでください。

Ubuntu の端末で、GPU が見えるかを確かめます。

```bash
nvidia-smi
```

GPU の名前とドライバの版が表示されれば大丈夫です。

## 3. 必要なパッケージを入れる（Ubuntu 側）

```bash
sudo apt update
sudo apt install -y python3.12 python3.12-venv fonts-noto-cjk
```

- `python3.12-venv` がないと `python3.12 -m venv` が失敗します
- `fonts-noto-cjk` は、絵コンテ動画と MP4 の字幕で日本語を描くためのフォントです。ないと日本語が □ になります
- 書き出しに使う ffmpeg は、`pip install` で入る `imageio-ffmpeg` に含まれています。`apt` で入れる必要はありません

## 4. 配布物を Ubuntu にコピーして照合する

Windows のブラウザで、リリースのページから `creative-ai-studio-v<VERSION>.tar.gz` と `SHA256SUMS` の
両方をダウンロードします。ファイル名が `(1)` 付きに変わっていると照合できないので、元の名前に直してください。

Ubuntu の端末で、Windows の「ダウンロード」フォルダから Linux 側（`~`）へコピーします。

```bash
WINUSER=ここをWindowsのユーザー名に書き換える
VERSION=1.1.0                # 候補版を試すときは 1.1.0-rc.10 など
mkdir -p ~/studio-download
cd ~/studio-download
cp "/mnt/c/Users/$WINUSER/Downloads/creative-ai-studio-v$VERSION.tar.gz" \
   "/mnt/c/Users/$WINUSER/Downloads/SHA256SUMS" .
sha256sum -c SHA256SUMS     # 「OK」と出ること
```

## 5. 展開して Python 環境を用意する

```bash
tar -xzf ~/studio-download/creative-ai-studio-v$VERSION.tar.gz -C ~
cd ~/creative-ai-studio-v$VERSION

python3.12 -m venv venv
./venv/bin/python --version            # Python 3.12.x
./venv/bin/pip install --upgrade pip
./venv/bin/pip install -r requirements.txt -c constraints.txt
```

`pip install` は [install-from-artifact.md](install-from-artifact.md) の手順 3 と同じコマンドです。
あちらのコマンドが変わったときは、あちらに合わせてください。PyTorch などで数 GB をダウンロードします。

GPU を使えるかを確かめます。

```bash
./venv/bin/python -c "import torch; print(torch.version.cuda, torch.cuda.is_available())"
```

`12.8 True` と出れば GPU を使えます。`False` のときは、手順 2 の `nvidia-smi` から見直してください。

## 6. 起動する

ポートを変えるときは `.env` を作って `API_PORT` を書きます（既定は 8000）。

```bash
cp .env.example .env
sed -i 's/^API_PORT=.*/API_PORT=8000/' .env    # 8000 以外にするなら数字を変える
./scripts/run_studio.sh
```

Windows のブラウザで `http://127.0.0.1:8000` を開きます（ポートを変えたらその番号）。
開けないときは `http://localhost:8000` も試してください。

別の Ubuntu の端末で、版を確かめます。

```bash
curl -s http://127.0.0.1:8000/health    # {"status":"ok"}
curl -s http://127.0.0.1:8000/version   # "release_tag":"v1.1.0"
```

止めるときは、`run_studio.sh` を動かしている端末で `Ctrl + C` を押します。

## 注意

- **Studio と作品は Linux 側（`~` の下）に置いてください。** `/mnt/c/...`（Windows 側のフォルダ）に
  置くと、ファイルの読み書きがとても遅くなります。Windows のエクスプローラーからは
  `\\wsl$\Ubuntu-24.04\home\<Linux のユーザー名>\` で見られます
- **`wsl --unregister` は実行しないでください。** その Ubuntu の中身が、作品もモデルも含めて全部消えます。
  作品の控えを取るときは、Studio を止めてから `data/` と `outputs/` を `/mnt/c/Users/<名前>/Documents/` などへ
  コピーします
- モデルは画面の「ダウンロード…」から取得してください。「手元のモデルを配置…」のフォルダ選択は、
  WSL2 では確かめていません（Linux では `zenity` か `kdialog` が必要です）
- 生成中にメモリが足りずに止まるときは、Windows の `%UserProfile%\.wslconfig` で WSL2 に渡すメモリを
  増やせます（未検証）。メモリ 64GB の PC では、初期設定（WSL2 に約 31GB）のまま足りました
- WSL2 の時計がずれ、あとで急に合うことがあります。ジョブの所要時間や作品の並び順がずれて見えますが、
  作品は失われません
- API は未認証です。`.env` の `API_HOST` は `127.0.0.1` のままにして、外から使えるようにしないでください
