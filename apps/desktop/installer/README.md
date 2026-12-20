# Creative AI Studio — インストーラー資材

このディレクトリの中身は、デスクトップインストーラーに同梱される
「バックエンド導入」用の資材です。設計の背景は
[docs/release/installer.md](../../../docs/release/installer.md) を参照してください。

| パス | 役割 |
| --- | --- |
| `windows/bootstrap.ps1` | 初回セットアップ。Python 検出 → ランタイム配置 → venv → 依存関係 → `.env` → デスクトップシェルへの受け渡し |
| `windows/hooks.nsh` | NSIS のインストール後／アンインストール後フック（スタートメニュー項目の作成・削除） |

`bootstrap.ps1` はインストール先の `bootstrap\bootstrap.ps1`
（既定では `%LOCALAPPDATA%\Creative AI Studio\bootstrap\bootstrap.ps1`）に配置され、
スタートメニューの **Creative AI Studio Setup** から実行されます。

手動で実行する場合:

```powershell
# GitHub の最新リリースから導入する
powershell -NoProfile -ExecutionPolicy Bypass -File "bootstrap.ps1"

# 手元のチェックアウトから導入する（オフライン／プロキシ環境向け）
powershell -NoProfile -ExecutionPolicy Bypass -File "bootstrap.ps1" -Source C:\path\to\komatsumugi-studio
```

主なオプション: `-Source`（チェックアウトまたは tarball）、`-Target`（配置先、既定は
`%LOCALAPPDATA%\CreativeAIStudio\runtime`）、`-Version`、`-SkipDependencies`。
