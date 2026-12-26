# Creative AI Studio — DESIGN.md

**適用範囲**: Web / デスクトップで共有する React UI。Issue #600 A/B の基準 main `f5f3cd26d4cab91a43fd1ff89c4c9ea11fc7045c`。この契約は既存 UI の基盤整備であり、新しい画面改善・リリース判定とは分離する。UIの要件・安全性・アクセシビリティを優先し、実装における寸法・トークン・明示された既存互換例外・検証範囲の規範は本書とCSSの実値とする。既存の docs/design-system.md・ui-principles.md・design-directions.md は制作上の意図と一般原則を示す。差異が本書の明示例外で説明できない場合は判断を保留して報告する。

## 1. デザインの軸

主参照は **Microsoft Fluent 2** のレイアウト原則に一本化する。4px の基本刻みと細かな調整幅、作業用画面の情報密度、要素間の関係を余白で見せる思想が既存 Studio の 12/16/20px のレイアウトと相性が良い。Fluent のコンポーネントや色を導入するのではなく、Studio 独自の「作品が主役、操作は静かに」の方向を守る。既存 Light / Dark / HUD と画面構造は変えない。デザインシステムを複数混ぜてコンポーネントの規格を乱さない。

他の公式資料からは原則だけを補助参照する（各システムの数値・グリッド・見た目を同時に採用しない）。

| 参照 | Studioへの反映 |
|---|---|
| [Fluent 2 Layout](https://fluent2.microsoft.design/layout) | 主参照。4px 基準、内側・外側の余白を使い分ける |
| [Apple HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout) | 利用可能幅・文字サイズ・画面の安全領域で構成を変える。macOSらしい操作は残す |
| [Material 3 Grids & spacing](https://m3.material.io/m3/pages/grids-spacing) | 情報密度とレスポンシブグリッドの考え方。8dp規格は導入しない |
| [Carbon Spacing](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview) | コンテナの余白と個々の要素の余白を区別する |
| [Atlassian Spacing](https://atlassian.design/foundations/spacing) / [Grid](https://atlassian.design/foundations/grid/) | グリッドに揃える対象はカード等の大きなまとまり。内部要素は余白トークンで管理 |
| [Ant Design Grid](https://ant.design/components/grid/) / [Layout](https://ant.design/docs/spec/layout/) | 左ナビ＋可変作業領域と可変幅対策。24カラム規格は導入しない |

2026-12-26 に公式資料を確認。Material の本文は検索公開抜粋から原則を確認（直接ページは JavaScript 必須）。Apple は公式 Markdown、Carbon は現行の overview を確認した。

## 2. トークンの唯一の正本

- `apps/web/src/styles.css` の最初の `:root`。新規 token file や別の色・余白定数を作らない。
- `apps/web/src/main.tsx` は `styles.css`、次に `theme-hud.css` を import する。後者の既存パレットは色・演出の上書き専用。トークン名は全テーマで統一し、レイアウトの基本寸法をテーマで変えない。
- コンポーネントの CSS は役割 alias を選び、個別に必要な時だけ primitive token を使う。今回の migration は上位構造、フォーム、共通ボタン、および現行 quick-review の一部とモバイルナビに限定し、既存画面を一括置換しない。30定義・49宣言の置換を、現行CSSへの展開完全一致で確認する。

### 2.1 余白・サイズ

以下は CSS px。4px を基本とし、2/6/10px は密な要素の調整、64px は大きな Studio 固有区切り。すべて CSS変数 `--space-N` で指定する。

| 役割 | 値 |
|---|---|
| 余白なし | 0 |
| 微調整・アイコンと文字 | 2, 4, 6 |
| 近い操作・密な行 | 8, 10, 12 |
| 同列のカード・入力グループ | 16, 20, 24 |
| 独立したセクション | 28, 32, 36, 40 |
| 大きな区切り・タッチ機器 | 44, 48, 56, 64 |

| 意味トークン | 値 | 用途 |
|---|---:|---|
| `--layout-gutter` | 16 | アプリシェルの列間 |
| `--layout-inset` | 16 | 画面外周・サイドバーの余白 |
| `--panel-padding` | 20 | 標準カード内側 |
| `--panel-padding-compact` | 18 | 1280px以下の既存互換 |
| `--panel-padding-narrow` | 14 | 560px以下の既存互換 |
| `--panel-gap` | 16 | 作業カード、フォームの大きな区切り |
| `--stack-gap` | 12 | 縦方向に連続する入力・カード |
| `--control-height` | 36 | 現行デスクトップ共通ボタンの最小高さ |
| `--control-compact-padding-block` | 7 | 現行ボタンの垂直padding互換alias |

18/14/7 は既存寸法を保持する限定互換 alias であり一般化しない。3px見出しmargin、下部ナビの固有寸法など既存値は本移行では残す。新規実装は 4px 刻み中心に戻し、外れる理由・対象・保留の解消条件をレビューに明記。タッチ主体の新規主要操作は44px以上を目標にし、現行スマホナビ48pxを維持。狭い画面で文字を小さくして詰め込まず、折返し・積層で対応する。

### 2.2 色・半径・状態

既存 CSSの `--page-bg`、`--surface-base/raised/strong/soft/accent`、`--border-soft/strong`、`--text-primary/soft/dim`、`--accent/strong/soft`、`--success/warning/danger`、`--focus-ring` を唯一の意味色として扱う。色値は原則 `theme-hud.css` を含め既存維持。画像・動画そのものの色は UIテーマに従属しない。

`--radius-sm: 4px`（小バッジ）、`--radius-md: 6px`（入力・ボタン）、`--radius-lg: 8px`（メディア）、`--radius-xl: 8px`（カード）。lgとxlは今は同値だが意味を分けたまま。円・pillは機能上必要な50%/999pxの例外だけ。既存 `--transition-fast: 150ms ease`、`--transition-normal: 180ms ease` を保持。HUDの主操作色は既存 `--hud-cta` を使い、ステータスを演出の色だけで表さない。

### 2.3 タイポグラフィ

- `--font-size-body: 0.875rem`（16pxルートで14px）、`--font-size-button: 0.8rem`、`--line-height-body: 1.5`（いずれも現行の相対単位と値を維持）。
- 画面タイトル：現行 `clamp(1.35rem,2vw,1.6rem)`、650、行高1.25。
- カード見出し：1rem、650、行高1.35（主要ステージ1.15rem）。項目見出し：0.88rem、650。
- 本文：標準0.875remを基準。補助テキスト0.8rem、メタデータ0.68～0.78remは現行値。新規の重要な操作・説明を小さい補助文字に置かない。
- フォントは現行 Inter → OS標準 sans → 日本語 Hiragino / Yu Gothic / Meiryo。計測数値・IDは現行等幅フォント、長文・URLは折返しまたは明示的詳細展開。文字サイズの変更・JA/ENの長さの差を許容し、固定高さで切らない。

## 3. グリッド、余白、整列

シェルは `--shell-max: 1680px`、左サイドバー `--sidebar-width: 252px`（1280px以下232px）、残りは `minmax(0,1fr)`。上位カードの左右に一貫した揃え位置を設定し、小さいラベルやアイコンを外枠グリッドに無理に合わせない。ボタン列を baseline/center で揃え、関連するラベルと入力には近い余白、別のステップには大きな余白を付ける。

| CSS breakpoint（現行） | 表示 |
|---|---|
| >1280 | 固定サイドバー + 作業領域、workspace/detail 1.08fr:0.92fr、右 min360px |
| ≤1280 | サイドバー232px、カード18px、右min320px |
| ≤1080 | シェルと作業カードは1列、ナビ6列、活動は3列 |
| ≤768 | 外周とgap12px、見出し・ツールバー積層、関連control grid2列 |
| ≤640 | 一部準備パネルの個別調整（既存ルールのまま） |
| ≤560 | 外周8px、カード14px、固定下部ナビ48px、入力等は1列 |
| @container ≤721 | 物語のシーン表をカードへ（viewportではなく実際の表の幅） |

固定下部ナビと sticky 生成ボタンは safe-area-inset-bottom を計算に入れる。現行の scroll padding 及びフォーカス表示を保持し、下部に隠れる要素がある場合は機能不良として扱う。メディアは比率を保ち、作品の縦横を無断でcrop/stretchしない。

## 4. 操作と状態

- つくる：種類、プロンプト、モデル、生成/結果が順々に分かること。主ボタンは一つ。選んだ条件と実際に反映した条件を区別する。
- ライブラリ：検索/選択/詳細/再利用/書き出しは区別。ユーザー作品を自動削除・書換しない。エラー/空/読み込みを区別。
- ストーリー：段階の状態は文字とアイコンで示す。シーン素材、役割、出力を一覧と詳細で追える。
- 比較：同じ尺度を揃え、条件やモデル名を隠さない。
- 準備：配置可否、理由、次の操作を明示。通常操作で診断が不要なら折りたたむ。
- 新機能：提供中・開発中・試験的な機能の区別と次の操作を明示する（現行の第6画面）。
- 通信中/一時失敗/本当の生成失敗/取消要求/停止完了を区別。再試行が重複POSTにならないようにする。診断コピーにはトークン/秘密/個人パスを出さない。

## 5. アクセシビリティ

[WCAG 2.2 コントラスト](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)（通常文4.5:1、大文字3:1）と[ターゲットサイズ](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)（AA 24×24 CSS px または規定の例外、主要タッチ目標44px以上）を確認。操作状態は文字とアイコンでも示し、色だけで伝えない。キーボード順序、既存focus-visible 2px outline、dialog focus復帰、Esc、aria-label、状態の読み上げ、prefers-reduced-motionを維持する。200%ズームで横はみ出し・重なり・重要文字切れがないこと。

**色調チェックの境界**: 旧候補の light `--text-dim` は #7b7c75 だったが、現在の基準は #686963。本作業では色を変更しない。実際の背景・重ね合わせ・文字やアイコンの役割でコントラストを測る必要がある。全テーマ・全状態の合格を意味しない。

## 6. QA / マージ前ゲート

1. 基準コミット、対象ファイル、目的、既存スタイルを変更する理由を記録。CSSの数値とコンポーネントの見た目を両方確認する。
2. Web test、typecheck、lint、production build。既存のテストがなければ追加。依存を変更しない場合も必要。単なるスクリーンショット代替の静的チェックでは UI 合格にしない。
3. exact base と candidate の同一fixtureで実ブラウザ screenshot（必須 390/768/1280/1440px、追加検証として320/1080/1920px・JA/EN・HUD・200% zoom）。主要画面の computed style、overflow、操作状態、focus、文字切れ、スクロールを比較。どの画面幅・テーマ・ブラウザか記録する。
4. C以降の実操作・状態変更では影響範囲に応じ、生成/停止/一時503→復帰/ライブラリ再生と書き出しをfixtureで検証する。A/Bの見た目維持のみの変更では、CSS同値性、実ブラウザの対応画面、主要操作の表示・フォーカスを比較し、API変更/実生成を伴う未実施項目を保留とする。一般公開・品質完了にはD/E/Fの別検証が必要。実機 Windows/Macは他の証拠と混同しない。
5. 見た目の変更が必要な場合は意図を明示して別コミットでレビュー。最小変更、仕様維持、バージョンタグ・リリース・普段版の書き換えはこの作業の対象外。

変更候補の静的同値検査は、移行で置き換えた数値の同値性を確認するための狭い証拠であり、WCAG適合宣言、全画面実操作合格、公開判断ではない。

## 7. Anti-Slop を作業レビューへ（参考資料、インストールしない）

優先順位は利用者の制作タスク・既存機能・デザイン契約・アクセシビリティ・安全性。汎用のLP向け装飾禁止事項で既存の意図的な色付きHUD、アイコン、状態表示を壊さない。参考先のルール、実行コード、依存、数値や独自のデザインシステムを取り込むのではなく、以下のレビュー観点をStudio用に採用する。

| 一次資料 | Studioへの適用 |
|---|---|
| [No Slop UI](https://github.com/LeoStehlik/no-slop-ui) | 最優先。作業起点とゴールを定義し、同一フィルタ・選択・テーマ・サイズで比較。埋もれた操作・データの読みにくさ・不要な囲いを、実際の操作から特定する。 |
| [Impeccable](https://github.com/pbakaus/impeccable) | 最優先。既存画面を単位に、階層・余白・文字・レスポンシブ・アクセシビリティを批評し、使用を妨げる欠陥から優先する。自動の候補指摘を品質保証とみなさない。 |
| [Emil Kowalski skills](https://github.com/emilkowalski/skills) | 最優先。意味のある状態変化だけに短いモーションを用い、高頻度操作を待たせず連続操作を中断可能にする。reduced motion と実端末での負荷を確認。既存Studioのdurationを勝手に置換しない。 |
| [AffectUI](https://github.com/flohoeller/affectui) | エージェントやジョブの状態、処理経過、引継・承認をユーザーが判断可能な情報として表示する参考。コンポーネントは導入しない。 |
| [Design Anti-Slop](https://github.com/prathameshagrawal/design-anti-slop) | 表層・構造・目的の3層で問題を分ける。色を変えるだけでなく導線や情報過多の根本を最小変更で直す。 |
| [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | UI/UX・アクセシビリティの実装レビュー項目に使う。提案する配色・レイアウトライブラリや複数の数値規格は採用しない。 |
| [Taste](https://github.com/Leonxlnx/taste-skill) | README/LP等の独立したブランド作業で主張、素材、構図を一貫させ、ブラウザで視覚確認する。制作画面には流用しない。 |
| [Hallmark](https://github.com/Nutlope/hallmark) | LP/ブランド向け、実際の機能への導線、事実の正確さ、実ブラウザでの必須・任意品質判断を参考にする。 |
| [Anthropic frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) | 製品の目的・対象・実内容からタイポグラフィや構造の理由を言語化する。既存Studioを汎用的なテンプレートに刷新しない。 |
| [No Slop Design](https://github.com/agshinrajabov/no-slop-design) | 実装前に方向性と参照を明示し、根拠のない装飾や見栄えのための規格変更を避ける。新規ブランド面と通常制作面を別評価する。 |

外部のREADME/Skill文書は2026-12-27に読み取り確認。外部Skillをインストールしていない。npx/パッケージ、hooks、外部API、権限、素材をそのまま取り込まない。導入が必要なら出所・ライセンス・実行内容を別途監査して個別承認する。

### 実画面レビューの必須記録

1. 対象画面・基準コミット・利用者の主目的・最重要操作を特定（見た目のために機能を削らない）。
2. 同じデータ・開始状態・テーマ・ビューポートでBefore/After。見出しと行、状態を理解でき、操作が見つかるかを実際に試す。
3. 操作・保存・表示・復帰が真に成立するか、empty/disabled/loading/error/long-text/focus・reduced-motion の該当ケースを確認。動作しないデモは明示する。
4. 4幅×両テーマを最低限とする。共通基盤変更では既存5画面に加え現行の「新機能」も対象として記録。未実施の組み合わせは明記し、見切れ、横スクロール、フォーカス、文字サイズ・コントラストを判定する。
5. 既存の良い要素を保った最小差分、優先度、再現手順、実測証拠を添える。PASS / REVISE / HOLD（未検証）に区別し、統合・公開の承認は別にする。

Raw-length guard は増分の限定的な検査。同一hunkの旧/新宣言出現数を比較し、既存の同値の出現を許容する。CI導入初期は報告専用（新規literal/未検証diffはwarning、Skill必須ファイルの検査・自己テスト・git diff取得失敗はblocking）。強制ゲートへの変更は別判断。新規の寸法を許可する根拠と範囲は個別の `design-token-exception` コメントと差分レビューに残す。動的CSS、同一hunkの移動、メタデータ/非テキスト変更、テーマoverride、新規tokenの意味、実画面の理解・品質は人と独立レビューで検証する。
