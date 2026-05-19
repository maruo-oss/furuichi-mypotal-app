# 社内マイポータル 仕様書

## 1. プロジェクト概要

### 1.1 目的
従業員が自身の基本情報、社内お知らせ、ヘルプ募集、提出書類状況を1つのポータルで確認・操作できる Google Apps Script ベースの社内 Web アプリ。

### 1.2 システム名称
**社内マイポータル (Mypotal-app)**

### 1.3 対象ユーザーと役職
| 役職 | 主な権限 |
| --- | --- |
| **管理者** | 全権限。マスタ編集、書類管理、PWリセット、お知らせ投稿、ヘルプ募集投稿（全店舗）|
| **店長** | お知らせ投稿、ヘルプ募集投稿（自店舗のみ）、シフト希望、コメント、Top閲覧 |
| **正社員** | シフト希望、コメント、お知らせ閲覧、要望投稿、Top閲覧 |
| **アルバイト** | 正社員と同じ |

### 1.4 規模想定
- 従業員数: 〜100名
- 店舗数: 数店舗〜数十店舗
- 同時アクセス: 常時5〜10名程度

---

## 2. 機能一覧

| メニュー | 説明 | 投稿/編集権限 |
| --- | --- | --- |
| 👤 マイページ | 自分のプロフィール表示、PW変更、未提出バッジ | - |
| 💬 要望・改善 | Google フォーム iframe による完全匿名投稿 | 全員 |
| 📅 ヘルプ募集 | 月単位カレンダーでシフト募集を可視化、希望ボタンで応募 | 管理者+店長 |
| 📢 お知らせ | 投稿、編集、削除、ピン留め、コメント、既読管理 | 管理者+店長 |
| 📋 提出書類 | 書類マスタ管理、社員×書類の提出マトリクス | 管理者 |

---

## 3. 認証・パスワード管理

### 3.1 ログイン
- **方式**: 社員ID + パスワード（独自認証）
- **PW保管**: SHA-256 + 社員ごとのランダム salt → Base64 でハッシュ化
- **セッション**: ランダムトークンを CacheService に保持（6時間 TTL、操作毎にリセット）
- **クライアント保持**: `sessionStorage` にトークン、全API呼び出しの第1引数で送信

### 3.2 パスワード変更ルート
1. **本人による変更**: マイページの「パスワードを変更する」モーダル
2. **強制変更**: `pwResetRequired = TRUE` の人は次回ログインで強制PW変更
3. **本人のリセット申請**: ログイン画面「パスワードをお忘れの方」→ 社員ID入力 → メールで一時PW送信（60秒クールダウン）
4. **管理者によるリセット**: `adminResetPassword(token, employeeId, newPw)` 関数

### 3.3 新規社員追加のPW発行フロー
1. 社員マスタに行を追加（基本情報入力）
2. `tempPassword` 列に初期PWを平文で入力（8文字以上）
3. GAS エディタで `hashPendingPasswords()` を実行
4. システムが SHA-256+salt でハッシュ化し、`tempPassword` 列をクリア、`pwResetRequired=TRUE` をセット
5. 本人へ初期PWを伝達 → 初回ログイン時に強制変更

### 3.4 アクセス制御
- Webアプリ公開範囲: **Workspace ドメイン限定**（`appsscript.json` の `access: DOMAIN`）
- 全サーバー関数の冒頭で `requireAuth_(token)` を実行
- 権限フラグの判定: `requirePerm_(token, 'masterEdit')` 等
- 認証失敗時は `{ ok:false, error:{ code:'UNAUTHORIZED' } }` 返却 → クライアントは自動ログアウト

### 3.5 権限フラグ
役職ごとのデフォルト権限：

| フラグ | 管理者 | 店長 | 正社員 | アルバイト |
| --- | :-: | :-: | :-: | :-: |
| masterEdit | ✓ | × | × | × |
| helpPost | ✓ | ✓ | × | × |
| noticePost | ✓ | ✓ | × | × |
| requestView | ✓ | × | × | × |
| commentPost | ✓ | ✓ | ✓ | ✓ |

- **masterEdit は jobType='管理者' に固定**（`roleFlagsJson` での上書き無効、設計上の安全装置）
- 他フラグは `roleFlagsJson` 列で個別上書き可（例: 特定の正社員に noticePost を付与）

---

## 4. 各機能仕様

### 4.1 ①マイページ
- **ヒーローカード**: 時間帯による挨拶（🌙/☀️/🌤/🌆）、名前、役職、所属店舗をグラデで表示
- **未提出書類バッジ**: 自分の未提出書類が1件以上ある場合に黄色バッジ表示、クリックで⑤へジャンプ
- **プロフィール詳細**: 絵文字付き行（📛📛 氏名、🎂 生年月日、🏪 所属店舗、💼 役職、✉️ メール、📆 入社日）
- **PW変更**: モーダル経由

### 4.2 ②要望・改善
- Google フォームを iframe で埋め込み
- 投稿は完全匿名（社員情報は付与しない）
- フォーム回答先のスプレッドシートは管理者/社長のみアクセス可（運用ルール）
- iframe で表示できない場合は「別タブで開く」リンクへフォールバック

### 4.3 ③ヘルプ募集（カレンダーUI）
- **表示**: 月単位カレンダー、月切替ボタン
- **過去日付**: 非表示（クリック不可・グレー）
- **日付セル**: その日の募集を店舗別カラーバーで最大3件表示、4件目以降は「+N件」
- **店舗カラー**: storeId のハッシュから自動生成
- **クリック**: その日の募集詳細モーダル
- **希望状況パネル**: カレンダー上に「自分の希望中/採用済みシフト」を一覧表示
- **更新ボタン**: 手動で再取得

#### 投稿フロー（管理者+店長）
- 店舗（管理者は全店舗、店長は自店舗のみ）/必要日/開始時刻/終了時刻/必要人数/説明
- 投稿時に役職と storeId 一致をバックエンド検証

#### シフト希望フロー（正社員+アルバイト+店長）
- 希望ボタン押下 → 管理者にメール通知
- 管理者が希望者一覧から採否決定 → 採用/不採用メール通知
- 必要人数を超えた採用も許容（上限自動締切なし）
- 希望取消は採否決定前のみ可能

### 4.4 ④お知らせ
#### 投稿項目
- タイトル、本文、公開範囲（全社 or 自店舗のみ）、ピン留めフラグ
- 添付ファイル機能は現在OFF（将来復活可能、バックエンド実装は残存）

#### 公開範囲ルール
- セレクトには「全社」「自店舗のみ（〇〇店）」の2択のみ表示
- 管理者: 任意の店舗 scope 指定可（マスタ編集権限による特例）
- 店長: 自店舗 scope のみバックエンドで許可

#### 機能
- **ピン留め**: 重要なお知らせを一覧最上部に固定、左ボーダー強調 + バッジ表示
- **編集**: タイトル/本文/scope/ピン留めを後から修正可（投稿者または管理者）
- **削除**: コメント・既読記録・添付ファイル（Drive）もカスケード削除
- **コメント**: 全閲覧者が投稿可、本人 + 管理者が削除可
- **既読管理**: 詳細モーダルを開いた時点で自動記録、投稿者+管理者が既読状況を確認可

### 4.5 ⑤提出書類
#### 書類マスタ管理（管理者）
- 書類追加・編集・削除
- 項目: 書類名、説明、提出期限、対象役職（複数選択）、有効フラグ
- 削除時は関連する提出記録もカスケード削除

#### 提出マトリクス（管理者）
- 社員×書類のグリッド表示
- セルクリックで提出済み/未提出を切替
- 「提出済み」「未提出」「期限超過」「対象外」の4状態を色分け
- 店舗フィルタで絞り込み（クライアント側、API再呼び出しなし）
- 「採用が必要人数を超えても許容」設計に合わせて期限超過の警告のみ

#### 個人ビュー（一般社員）
- 自分が提出対象になっている書類のリスト
- 未提出/提出済み/期限超過のステータス
- 期限超過は赤左ボーダー
- マイページに「未提出 N 件」のバッジ表示

#### 設計メモ
- 未提出は「レコードなし」で表現するシンプル設計
- 役職フィルタ: `targetJobTypes` の JSON 配列に `jobType` が含まれる社員のみ対象
- 空配列 = 全員対象

---

## 5. データ設計（スプレッドシート）

### 5.1 社員マスタ
| 列 | 型 | 説明 |
| --- | --- | --- |
| employeeId | string | 一意ID (例: E001) |
| passwordHash | string | SHA-256+salt のハッシュ |
| salt | string | ランダム salt |
| fullName | string | 氏名 |
| birthDate | date | 生年月日 |
| storeId | string | 所属店舗ID（管理者は空欄可） |
| jobType | string | `管理者` / `店長` / `正社員` / `アルバイト` |
| roleFlagsJson | string | 権限フラグ上書きJSON（空欄でデフォルト） |
| email | string | メールアドレス |
| active | bool | 在籍フラグ |
| hireDate | date | 入社日 |
| leaveDate | date | 退職日（任意） |
| pwResetRequired | bool | 初回/強制変更フラグ |
| tempPassword | string | 平文PW入力欄（hashPendingPasswords実行で空に） |
| updatedAt | datetime | 更新日時 |

### 5.2 Stores
| storeId | storeName |
| --- | --- |

### 5.3 HelpRequests
| 列 | 型 | 説明 |
| --- | --- | --- |
| requestId | string | 一意ID |
| storeId | string | 募集対象店舗 |
| postedBy | string | 投稿者 employeeId |
| helpDate | date | 必要日 |
| startTime | string | 開始時刻 (HH:MM) |
| endTime | string | 終了時刻 (HH:MM) |
| requiredCount | number | 必要人数 |
| description | string | 内容説明 |
| status | string | `open` / `closed` |
| createdAt | datetime | |

### 5.4 HelpApplications
| applicationId | requestId | applicantId | status | appliedAt | decidedAt |

status: `applied` / `accepted` / `rejected` / `canceled`

### 5.5 Notices
| noticeId | title | body | scope | postedBy | attachmentUrls | pinned | createdAt | updatedAt |

- scope: `all` または `storeId`
- attachmentUrls: JSON 配列（fileId, name, url, mimeType）
- pinned: bool

### 5.6 NoticeComments
| commentId | noticeId | authorId | body | createdAt |

### 5.7 NoticeReads
| noticeId | employeeId | readAt |

### 5.8 書類マスタ
| 列 | 型 | 説明 |
| --- | --- | --- |
| documentId | string | 一意ID (例: D260519183045) |
| name | string | 書類名 |
| description | string | 説明・備考 |
| dueDate | date | 提出期限 |
| targetJobTypes | string | 対象役職JSON配列（空配列 = 全員） |
| active | bool | 有効/無効 |
| createdAt | datetime | |
| updatedAt | datetime | |

### 5.9 提出記録
| submissionId | documentId | employeeId | status | confirmedAt | confirmedBy | note |

status: `submitted`（提出済み）。未提出はレコードなしで表現。

### 5.10 AuditLog
| timestamp | actor | action | target | detail |

主要 action: `LOGIN`, `LOGIN_FAIL`, `PW_CHANGE`, `PW_RESET`, `PW_RESET_REQ`, `PW_HASH`, `HELP_CREATE`, `HELP_APPLY`, `HELP_DECIDE`, `NOTICE_CREATE`, `NOTICE_UPDATE`, `NOTICE_PIN`, `NOTICE_DELETE`, `DOC_CREATE`, `DOC_SUBMIT_MARK` 等

---

## 6. 技術仕様

### 6.1 開発環境
- **言語**: Google Apps Script (.gs) + HTML/CSS/JS
- **ビルド**: なし（GAS エディタで直接編集）
- **デプロイ**: GAS エディタからウェブアプリ公開

### 6.2 プロジェクト構造
```
Mypotal-app/
├── README.md         # 本ドキュメント
├── Code.gs           # サーバー実装全般
├── Index.html        # メインHTML（ログイン + 5ビュー + 各種モーダル）
├── Styles.html       # CSS
└── Client.html       # クライアントJS
```

GAS エディタ側では：
- スクリプト: `Code.gs`
- HTML: `Index` / `Styles` / `Client`
- マニフェスト: `appsscript.json`（プロジェクト設定で有効化）

### 6.3 スクリプトプロパティ
| キー | 用途 |
| --- | --- |
| `SPREADSHEET_ID` | マスタ・データ格納スプレッドシートID（必須） |
| `GOOGLE_FORM_URL` | ②要望フォームURL（機能②使用時） |
| `DRIVE_FOLDER_ID` | お知らせ添付保存先（添付機能復活時） |

### 6.4 appsscript.json（マニフェスト）
```json
{
  "timeZone": "Asia/Tokyo",
  "dependencies": {},
  "exceptionLogging": "STACKDRIVER",
  "runtimeVersion": "V8",
  "webapp": {
    "access": "DOMAIN",
    "executeAs": "USER_DEPLOYING"
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/script.send_mail",
    "https://www.googleapis.com/auth/script.container.ui",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/userinfo.email"
  ]
}
```

ポイント：
- `access: DOMAIN` で Workspace ドメイン限定公開
- `drive`（フル）スコープ。`drive.file` だと既存フォルダの参照不可

---

## 7. UI/UXデザイン

### 7.1 デザイン方針
- **モバイルファースト**: スマートフォン利用前提
- **絵文字活用**: メニュー・プロフィール・各種ラベルに絵文字
- **カラーパレット**: インディゴ→紫のグラデーション（`#6366f1` → `#8b5cf6`）
- **モーション**: ビュー切替時の fadeIn、ボタン押下時の scale 反応
- **タッチ最適化**: ボタン領域大きめ、ハードウェアアクセラレーション

### 7.2 レスポンシブ
- モバイル: ドロワーメニュー（☰）、フォントサイズ調整
- PC: サイドバー固定、最大幅 1000px

---

## 8. セットアップ手順（管理者向け）

### 8.1 GoogleWorkspace 側準備
1. **スプレッドシート作成**: 新規スプレッドシートを作成、URL の `/d/{ID}/edit` の ID をメモ
2. **Google フォーム作成**（要望機能を使う場合）: 質問1問程度のフォームを作成、回答先スプレッドシートを管理者のみアクセス可に。フォーム公開URL（viewform）をメモ
3. **Drive フォルダ作成**（添付機能を使う場合）: お知らせ添付保存先フォルダを作成、URL の `/folders/{ID}` の ID をメモ

### 8.2 GAS プロジェクト準備
1. **新規スタンドアロンGASプロジェクト作成**
2. **4ファイルを貼り付け**: Code.gs / Index.html / Styles.html / Client.html
3. **マニフェスト有効化**: ⚙ プロジェクト設定 → 「`appsscript.json` マニフェスト ファイルをエディタで表示する」にチェック → 上記6.4の内容を貼り付け
4. **スクリプトプロパティ登録**: ⚙ プロジェクト設定 → スクリプト プロパティに `SPREADSHEET_ID` 等を登録

### 8.3 初期データ作成
GAS エディタの関数選択から以下を順に実行：

1. **`authorizeAllScopes`**: OAuth承認画面が出るので「許可」（Drive/Gmail/Spreadsheet 権限）
2. **`setupSheets`**: 必要な全シートをヘッダー付きで自動生成
3. **`seedSampleStores`**: 動作確認用に S01/S02/S03 の3店舗を投入（任意）
4. **`seedSampleAdmin`**: 初期管理者 E001 / 初期PW `ChangeMe2026!` を投入

### 8.4 デプロイ
1. **デプロイ → 新しいデプロイ → 種類: ウェブアプリ**
2. アクセス: **ドメイン内のユーザー**、実行: **自分（デプロイ者）**
3. デプロイ → 発行された URL を社内共有

### 8.5 動作確認
- E001 / `ChangeMe2026!` でログイン
- 強制PW変更モーダル → 新PW設定
- マイページが正しく表示されることを確認

---

## 9. 運用マニュアル

### 9.1 社員追加
1. 社員マスタに新規行を追加
2. 基本情報を入力（employeeId, fullName, jobType, storeId, email, active=TRUE 等）
3. `tempPassword` 列に初期PWを平文入力（8文字以上）
4. GAS エディタで `hashPendingPasswords` を実行
5. 本人へ初期PWを伝達

### 9.2 退職処理
- 社員マスタの該当行の `active` を `FALSE` に、`leaveDate` を記入
- 即時ログイン不可になる（過去の投稿・コメントは履歴として保持）

### 9.3 店舗追加
- Stores シートに `storeId` / `storeName` を追加するだけ

### 9.4 PWリセット
- 本人申請: ログイン画面「パスワードをお忘れの方」→ メールで一時PW送信
- 管理者強制リセット: 該当社員行の `tempPassword` 列に新PW入力 → `hashPendingPasswords()` 実行

### 9.5 ヘルプ募集
- 管理者は全店舗の募集を投稿可
- 店長は自店舗の募集のみ投稿可
- 希望者一覧から「採用」を押すと希望者にメール通知

### 9.6 提出書類
- 書類マスタを管理者UIから追加
- 提出マトリクスでセルクリックして提出済みフラグ切替
- 削除すると関連する提出記録も消えるので注意

### 9.7 AuditLog
- 重要操作の履歴。トラブル時の追跡に利用
- 月次で別シートにアーカイブする運用を推奨（容量肥大化防止）

---

## 10. 制約事項・前提条件

### 10.1 制約
- GAS 1実行あたり最大6分
- Gmail送信クォータ（Workspace 1500通/日）
- スプレッドシート10万セル超で劣化
- iframe による Google フォーム埋め込みは環境依存

### 10.2 前提
- Workspace アカウントで運用（ドメイン限定公開のため）
- 全従業員に Workspace のメールアドレスあり
- 管理者が1〜2名存在

---

## 11. 主要関数リファレンス（GAS エディタから手動実行可能なもの）

| 関数名 | 用途 |
| --- | --- |
| `setupSheets()` | 必要シート（全10シート）の自動生成 |
| `authorizeAllScopes()` | OAuth権限承認（Drive/Gmail/Spreadsheet） |
| `seedSampleAdmin()` | サンプル管理者 E001 を投入 |
| `seedSampleStores()` | サンプル店舗 S01/S02/S03 を投入 |
| `hashPendingPasswords()` | `tempPassword` 列の平文PWをハッシュ化 |
| `createInitialAdmin(id, name, email, pw)` | 任意の初期管理者を作成 |
| `adminResetPassword(token, employeeId, newPw)` | 管理者によるPWリセット |

---

## 12. 変更履歴サマリ（要件定義書からの変更点）

- 役職を 6種類 → 4種類に簡略化（管理者/店長/正社員/アルバイト）
- 社長役職を廃止（要望閲覧は管理者運用に統合）
- マネージャー役職を店長にリネーム
- お知らせにピン留め・編集機能追加
- お知らせ添付ファイル機能を一旦OFF（バックエンドは残存）
- お知らせ公開範囲を「全社/自店舗のみ」の2択に制限
- ヘルプ募集をカレンダー UI に刷新（月単位、店舗別カラー、過去日付非表示）
- ヘルプ募集に必要人数・開始/終了時刻フィールドを追加
- ⑤ 提出書類メニューを新規追加
- 認証フローに tempPassword 列+自動ハッシュ化を追加
- PWリセット（本人申請メール式）機能を追加
- スクリプトプロパティから ADMIN_NOTIFY_EMAIL を削除
- Drive 共有を ANYONE_WITH_LINK → DOMAIN_WITH_LINK に変更
- Web アプリ公開範囲を「全員（匿名）」→ Workspace ドメイン限定に変更
- UIをモバイルファースト + 絵文字使用で刷新

---

**最終更新**: 2026-05-19
**バージョン**: 2.0
