# セキュリティポリシー / Security Policy

## 対象のバージョン / Supported versions

| バージョン | セキュリティ修正 |
| --- | --- |
| 1.1.x | 対象 |
| 1.0.x | 対象外（1.1 に更新してください） |
| 1.0 より前 | 対象外 |

Creative AI Studio は、自分のパソコンの中だけで使う前提のアプリです。API は認証がなく、
既定では loopback（`127.0.0.1`）にだけ応答します。外部に公開する設定は想定していません。

## 脆弱性の報告 / Reporting a vulnerability

公開の issue には書かず、GitHub の
[Private vulnerability reporting](https://github.com/codetea-ping999/komatsumugi-studio/security/advisories/new)
から報告してください。再現手順、影響する版、想定される影響を書いてもらえると助かります。

個人で開発しているため、返事や修正の時期は約束できません。受け付けた報告は確認して、
修正する場合は CHANGELOG とリリースノートに記載します。

Please do not open a public issue. Report privately through GitHub's
private vulnerability reporting link above. This is a personal project, so
response times are best effort.
