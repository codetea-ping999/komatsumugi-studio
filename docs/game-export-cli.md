# コマンドでゲームに素材を入れる

スタジオの作品を、Unity・Unreal Engine・Godot のプロジェクトのフォルダへ直接入れます。スタジオを
起動したまま使います。Python 3.10 以降があれば、追加のインストールは要りません。

```bash
python3 scripts/game_export.py --list
python3 scripts/game_export.py --project 森の冒険 --into ~/MyGame
```

Windows では `python3` の代わりに `py` を使います。

| エンジン | 見分け方 | 入れる場所 |
| --- | --- | --- |
| Unity | `Assets` と `ProjectSettings` | `Assets/KomatsumugiStudio/<名前>` |
| Godot | `project.godot` | `komatsumugi_studio/<名前>` |
| Unreal Engine | `*.uproject` | `KomatsumugiStudio/<名前>`（エディタへのドラッグは手作業） |

| 指定 | 意味 |
| --- | --- |
| `--project` | プロジェクトの名前か ID |
| `--asset` | 作品の ID。何度でも書けます（画面の「成果物 ID」） |
| `--folder` | 作るフォルダの名前。日本語だけのプロジェクト名は `game_pack` になるので、2 つ目からは必要です |
| `--url` | スタジオの API。省くと `.env` の `API_PORT` を使います |

「ゲーム用に軽くする」で作った 3D は、当たり判定用の形と遠くで使う形も一緒に入ります。使い方は、入れた
フォルダの `README.md` にエンジンごとに書いてあります。

## もう一度実行したとき

- 同じ名前のファイルを更新し、新しい作品を足します。何も削除しません。
- ゲーム側で直した素材は上書きせず、名前を表示します。`README.md` と `manifest.json` は毎回作り直します。
- 作品を消したなどで、同じファイル名が別の作品を指すようになるときは、何も書かずに止まります。
