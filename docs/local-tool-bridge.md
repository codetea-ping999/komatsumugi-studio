# ローカル 3D ツールの差し込み口

画像から 3D、テクスチャ付け、リギング、動きのモデルは、それぞれ別の Python 環境・CUDA・利用条件が
必要です。スタジオはこれらを直接読み込まず、同じパソコンで動く小さな HTTP プログラム（ブリッジ）に
仕事を渡します。

**いま入っているのは差し込み口だけです。** モデルもブリッジ本体も同梱していません。4 つの manifest は
`"enabled": false` で、画面にも `GET /models` にも出ません。

| task_type | 入力 | manifest | 既定の接続先 |
| --- | --- | --- | --- |
| `image-to-3d` | 画像 | `models/manifests/3d/image-to-3d-bridge.json` | `http://127.0.0.1:8811` |
| `texture-3d` | GLB | `models/manifests/3d/texture-bridge.json` | `http://127.0.0.1:8812` |
| `rig-3d` | GLB | `models/manifests/3d/rig-bridge.json` | `http://127.0.0.1:8813` |
| `animate-3d` | GLB | `models/manifests/3d/motion-bridge.json` | `http://127.0.0.1:8814` |

どの task も GLB を 1 つ返します。

## ブリッジが答える HTTP

| メソッド | パス | 返すもの |
| --- | --- | --- |
| `GET` | `/health` | `{"status": "ok", "tasks": ["image-to-3d"]}` |
| `POST` | `/v1/jobs` | `{"id": "英数字と _ -"}` |
| `GET` | `/v1/jobs/{id}` | `{"status": "queued\|running\|succeeded\|failed", "progress": 0.4, "error": "理由"}` |
| `GET` | `/v1/jobs/{id}/result` | GLB の中身 |
| `DELETE` | `/v1/jobs/{id}` | 止めて片付ける。成功・失敗・キャンセルのどれでも最後に呼ばれる |

`POST /v1/jobs` は multipart です。`request` に `{"task", "prompt", "seed", "params"}` の JSON、`input` に
入力ファイルが入ります。

## 守っていること

- 接続先は `127.0.0.1` / `localhost` / `::1` の `http` だけです。外に出す設定はありません。
- ライブラリ内のファイル名や ID は渡しません。
- 受け取った GLB は検査し、読めないファイルなら job を失敗にして何も残しません。上限は 512 MiB です。
- 制限時間は manifest の `default_params.timeout_seconds`（既定 1800 秒）です。

## つなぐとき

1. モデルの利用条件を確かめ、別の環境に入れ、上の HTTP に答えるブリッジを用意します。
2. manifest の `enabled` を `true` にします。`download` に利用条件を書いておくと、ゲーム用の書き出しの
   一覧にも載ります。書かなければ「要確認」になります。
3. `POST /generate/3d-from-asset` で動かします。ブリッジが起動していなければ、queue に入れる前に 422 を返します。
4. 画面のボタンは、実際のモデルで最後まで動くのを確かめてから足します。
