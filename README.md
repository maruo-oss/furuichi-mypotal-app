# 社内マイポータル 仕様書

## 1. プロジェクト概要

### 1.1 目的
従業員が自身の基本情報、社内お知らせ、ヘルプ募集、提出書類状況を1つのポータルで確認・操作できる Google Apps Script ベースの社内 Web アプリ。

### 1.2 システム名称
**社内マイポータル (Mypotal-app)**

### 1.3 対象ユーザーと役職

社員には **`jobType`（権限の単位）** と **`positionLabel`（表示用の役職名）** の 2 軸を持たせる。  
権限ロジックは `jobType` のみを見るので、表示用の役職は柔軟に増減できる。

| 表示用役職 (`positionLabel`) | 権限 (`jobType`) | 主な権限 |
| --- | --- | --- |
| **管理者** | 管理者 | 全権限。マスタ編集、書類管理、社員追加、PWリセット、お知らせ投稿、ヘルプ募集投稿、要望閲覧 |
| **部長 / 室長** | 管理者 | 表示は「部長」「室長」、権限は管理者と同等 |
| **店長** | 店長 | 管理者と同等（**PWリセットと社員追加のみ管理者専用**）。さらに本人もヘルプに立候補可 |
| **サブマネージャー** | 店長 | 店長と同じ権限。表示用ラベルだけ「サブマネージャー」 |
| **正社員** | 正社員 | シフト希望、コメント、お知らせ閲覧、要望投稿、Top閲覧 |
| **アルバイト** | アルバイト | 正社員と同じ |
| **その他** | 正社員 | 正社員と同じ（未分類用） |

> 役職→権限のマッピングは `Code.gs` の `POSITION_TO_JOB` に集約。新しい役職を増やしたい場合は `POSITION_LABELS` / `POSITION_TO_JOB` を1ヶ所追記すれば UI から選択できるようになる。

### 1.4 規模想定
- 従業員数: 〜100名
- 店舗数: 数店舗〜数十店舗
- 同時アクセス: 常時5〜10名程度

---

## 2. 機能一覧

| メニュー | 説明 | 投稿/編集権限 |
| --- | --- | --- |
| 👤 マイページ | 自分のプロフィール表示、**基本情報の自己編集**、PW変更、未提出バッジ | 全員（自分の情報のみ） |
| 💬 要望・改善 | Google フォーム iframe による完全匿名投稿 | 全員 |
| 📅 ヘルプ募集 | 月単位カレンダーでシフト募集を可視化、希望ボタンで応募。Googleカレンダー導線あり | 管理者+店長 |
| 📢 お知らせ | 投稿、編集、削除、ピン留め、コメント、既読管理、スコープ別グルーピング、リアクション | 管理者+店長 |
| 📋 提出書類 | 書類マスタ管理、社員×書類の提出マトリクス | 管理者+店長 |
| 👥 社員管理 | 一覧表示、新規追加 + 初回ログインメール自動送信、**既存社員の編集（氏名・メール・役職・店舗・在籍状態）**、メール再送（PW再発行） | **管理者のみ** |
| ❓ 使い方 | ヘッダー右上（ログアウト隣）のボタンで、各メニューの使い方を表示するヘルプモーダル | 全員 |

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
4. **管理者によるリセット**: `adminResetPassword(token, employeeId, newPw)` 関数（**jobType='管理者' のみ実行可能**。店長は他項目は管理者と同等だが、PWリセットだけは行えない）

### 3.3 新規社員追加のPW発行フロー

#### 推奨: 管理者画面から追加（v2.6〜）
1. 管理者でログインし、サイドバー **「👥 社員管理」** → **「＋ 新規追加」**
2. 氏名 / メール / 役職 / 主店舗 / 兼務店舗 を入力して登録
3. システムが社員ID（`E0xx`）を自動採番、初期PWをランダム生成、SHA-256+salt でハッシュ化
4. **入力したメールアドレスに初期PWを自動送信**（`MailApp.sendEmail`）
5. 本人は初回ログイン直後に強制PW変更

#### 旧方式: スプレッドシート直編集
1. 社員マスタに行を追加（基本情報入力）
2. `tempPassword` 列に初期PWを平文で入力（8文字以上）
3. GAS エディタで `hashPendingPasswords()` を実行
4. システムが SHA-256+salt でハッシュ化し、`tempPassword` 列をクリア、`pwResetRequired=TRUE` をセット
5. 本人へ初期PWを伝達 → 初回ログイン時に強制変更

#### バッチ追加（GAS エディタから）
- `seedNewEmployees(actorEmployeeId)` で人物リストを一括登録 + メール送信
- `resendAllPendingWelcomes(actorEmployeeId)` で **未ログイン者全員に PW 再発行 + メール再送**（メール送信失敗からの復旧用）

### 3.4 アクセス制御
- Webアプリ公開範囲: **Workspace ドメイン限定**（`appsscript.json` の `access: DOMAIN`）
- 全サーバー関数の冒頭で `requireAuth_(token)` を実行
- 権限フラグの判定: `requirePerm_(token, 'masterEdit')` 等
- 認証失敗時は `{ ok:false, error:{ code:'UNAUTHORIZED' } }` 返却 → クライアントは自動ログアウト
- **在籍判定**: ログイン・セッション確認・パスワードリセットでは `active === false`（明示的に無効化された人）のみブロック。`active` 列が空欄の社員は有効として扱う（手作業で行追加した際の入れ忘れで締め出されない設計）

### 3.5 権限フラグ
`jobType` ごとのデフォルト権限：

| フラグ | 管理者<br>(管理者 / 部長 / 室長) | 店長<br>(店長 / サブマネージャー) | 正社員 | アルバイト |
| --- | :-: | :-: | :-: | :-: |
| masterEdit | ✓ | ✓ | × | × |
| helpPost | ✓ | ✓ | × | × |
| noticePost | ✓ | ✓ | × | × |
| requestView | ✓ | ✓ | × | × |
| commentPost | ✓ | ✓ | ✓ | ✓ |

- **店長は masterEdit を含む全フラグが管理者と同等**。例外として次の操作は `jobType='管理者'` ハードチェックで管理者専用：
  - `adminResetPassword`（PWリセット）
  - `createEmployeeWithEmail` / `resendWelcomeEmail`（社員新規追加・PW再発行）
  - サイドバー「👥 社員管理」へのアクセス
- **masterEdit は jobType='管理者' または '店長' に固定**（`roleFlagsJson` での昇格は無効、設計上の安全装置）
- ヘルプ立候補可否は `jobType` で判定（管理者=不可、店長=可）。立候補は `masterEdit` ではなく `jobType` を見るため、店長は管理機能と立候補機能の両方を使える。
- 他フラグは `roleFlagsJson` 列で個別上書き可（例: 特定の正社員に noticePost を付与）

---

## 4. 各機能仕様

### 4.1 ①マイページ
- **ヒーローカード**: 時間帯による挨拶（🌙/☀️/🌤/🌆）、名前、役職、所属店舗をグラデで表示
- **未提出書類バッジ**: 自分の未提出書類が1件以上ある場合に黄色バッジ表示、クリックで⑤へジャンプ
- **プロフィール詳細**: 絵文字付き行（📛📛 氏名、🎂 生年月日、🏪 所属店舗、💼 役職、✉️ メール、📆 入社日）
- **基本情報の自己編集**（v2.7〜）: 「✏️ 基本情報を編集する」モーダルから、本人が **氏名・生年月日・メール・入社日** を自由に変更可能。
  - ログインしていれば誰でも自分の情報を編集できる（`updateMyProfile` は `requireAuth_` のみ）
  - **役職(`jobType`)・所属店舗は自己編集の対象外**（権限の自己昇格や所属の自己変更を防止。これらの変更は管理者に依頼）
  - メールは他社員との重複チェックあり。パスワードは変更されない（PW変更は別モーダル）
  - 監査ログ action: `PROFILE_SELF_UPDATE`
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
- **希望状況パネル**: カレンダー上に「自分の希望中/採用済みシフト」を一覧表示（管理者のみ非表示、店長は表示）
- **更新ボタン**: 手動で再取得
- **📆 Googleカレンダーボタン**: ヘッダ右側に `https://calendar.google.com/` を別タブで開くリンク（ログイン中ユーザーのマイカレンダーが開く）

#### 投稿フロー（管理者+店長）
- 店舗（管理者・店長ともに全店舗から選択可）/必要日/開始時刻/終了時刻/必要人数/説明
- バックエンドの scope 検証は `masterEdit` 権限（管理者・店長）であれば任意店舗を許容

#### シフト希望フロー（正社員+アルバイト+店長）
- 希望ボタン押下 → 管理者にメール通知
- 管理者が希望者一覧から採否決定 → 採用/不採用メール通知
- 必要人数を超えた採用も許容（上限自動締切なし）
- 希望取消は採否決定前のみ可能
- **店長も立候補可**：管理者のみ立候補不可（`jobType==='管理者'` で拒否）。店長は管理ボタン（希望者一覧/締切る）と立候補ボタンの両方が表示される。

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
- **削除**: コメント・既読記録・リアクション・添付ファイル（Drive）もカスケード削除
- **コメント**: 全閲覧者が投稿可、本人 + 管理者が削除可
- **既読管理**: 詳細モーダルを開いた時点で自動記録、投稿者+管理者が既読状況を確認可

#### スコープタグ＆グルーピング
- 一覧は次の4セクションで自動グルーピング：
  1. 📌 **ピン留め**（pinned=true のもの、scope に関係なく最上部）
  2. 🏢 **全社向け**（scope='all'）
  3. 🏪 **自店舗向け**（scope ∈ 自分の主店舗 / 兼務店舗）
  4. 🏬 **他店舗向け**（masterEdit 権限者が他店舗 scope を見るとき用、通常の正社員/アルバイトには発生しない）
- 各カード・詳細モーダルに「スコープタグ」を表示。全社=インディゴ、店舗=storeId カラー（`ensureStoreColor_`）。
- 兼務店舗（`secondaryStoreIds`）に登録された店舗のお知らせも「自店舗向け」として表示・閲覧可能。バックエンドでも `getEmployeeStoreIds_` で主店舗 + 兼務店舗を判定。

#### 確認リアクション
- お知らせ詳細モーダル下部に固定5種のリアクションピッカー：`✅` `👍` `🙏` `👀` `🎉`
- 押下/取消はトグル（同じ絵文字を再押下で取り消し）。1人が複数種の絵文字を同時に押せる。
- 各リアクションには件数と押下者リスト（氏名）が**全閲覧者に公開**で表示される。
- 一覧カード下部には押下件数 > 0 の絵文字をチップで簡易表示し、自分が押したものはハイライト。
- 監査ログ action: `NOTICE_REACT`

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

### 4.6 ⑥社員管理（管理者専用、v2.6〜）
管理者でログインすると、サイドバーに **「👥 社員管理」** が表示される。

#### 一覧表示
- 社員ID / 氏名 / 役職 / 主店舗 + 兼務店舗 / メール / 状態（有効・未ログイン・無効）/ 操作 のテーブル
- 検索: 氏名・社員ID・メールで部分一致
- フィルタ: 役職別の絞り込み
- 「編集」ボタン: 既存社員の社員マスタ情報を編集（後述）
- 「メール再送」ボタン: 該当社員の PW を再発行 + 案内メールを再送

#### 既存社員の編集（v2.7〜）
- 一覧の「編集」ボタンから、新規追加と同じモーダルを編集モードで開く
- 編集できる項目: **氏名・メール・役職（`positionLabel`）・主店舗・兼務店舗・在籍状態（有効／無効）**
- 役職→`jobType` は新規追加と同じく自動マッピング。変更すると権限も追従する
- メールは他社員との重複チェックあり。パスワード・社員IDは変更されず、メール送信も行わない
- **自分自身を「管理者」以外の役職に変更することは不可**（社員管理画面から自分を締め出すことを防ぐ安全装置）
- サーバー API: `updateEmployeeProfile(token, payload)`（`masterEdit` 権限で実行）／監査ログ action: `EMP_UPDATE`

#### 新規追加フォーム
- 氏名・メールアドレス・**役職**（`POSITION_LABELS` から選択）・**主店舗**・**兼務店舗（複数選択）**
- 役職→`jobType` は自動マッピング（部長/室長→管理者、サブマネージャー→店長 等）
- 登録時：
  1. 社員IDを `E001` から連番で自動採番
  2. 8 文字の初期PWをランダム生成
  3. SHA-256+salt でハッシュ化して社員マスタに追加
  4. **入力したメールアドレスへ初期PWと社員IDを自動送信**（`MailApp`）
  5. `pwResetRequired=TRUE` をセット → 初回ログインで強制PW変更

#### バッチ追加（GASエディタ）
- `seedNewEmployees(actorEmployeeId)`: 開発者がハードコードした社員リストを一括登録（既存メールはスキップ）
- `resendAllPendingWelcomes(actorEmployeeId)`: `pwResetRequired=TRUE` の全員に対し、新しい初期PWを発行 + メール再送

### 4.7 ❓使い方（アプリヘルプ）
ヘッダー右上の **「❓ 使い方」** ボタン（ログアウトの隣）から、各メニューの使い方を説明するモーダルを開ける。

- 対象: 全ログインユーザー
- 内容: マイページ / 要望・改善 / ヘルプ募集 / お知らせ / 提出書類 / 社員管理 / パスワードを忘れたとき
- **「👥 社員管理」の説明は管理者にのみ表示**（`isTrueAdmin_()` で出し分け）
- 実装: `Index.html` の `#helpModal`、`Client.html` の `openHelpModal()` / `closeHelpModal()`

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
| storeId | string | 主店舗ID（管理者は空欄可） |
| jobType | string | `管理者` / `店長` / `正社員` / `アルバイト`（権限の単位） |
| roleFlagsJson | string | 権限フラグ上書きJSON（空欄でデフォルト） |
| email | string | メールアドレス |
| active | bool | 在籍フラグ。**明示的に `FALSE` のときのみ無効**（空欄・`TRUE` は有効として扱う）。退職者等は `FALSE` を入れて無効化する |
| hireDate | date | 入社日 |
| leaveDate | date | 退職日（任意） |
| pwResetRequired | bool | 初回/強制変更フラグ |
| tempPassword | string | 平文PW入力欄（hashPendingPasswords実行で空に） |
| updatedAt | datetime | 更新日時 |
| positionLabel | string | 表示用役職名 (`管理者` / `部長` / `室長` / `店長` / `サブマネージャー` / `正社員` / `アルバイト` / `その他`) |
| secondaryStoreIds | string | 兼務店舗の storeId 配列（JSON文字列、例: `["S05","S07"]`） |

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

### 5.7.1 NoticeReactions
| reactionId | noticeId | employeeId | emoji | createdAt |

- 1人×お知らせ×絵文字の組み合わせで一意（同じ絵文字を二重に押せない）
- emoji は固定セット `✅ / 👍 / 🙏 / 👀 / 🎉` のいずれか。それ以外は API でリジェクト
- お知らせ削除時にカスケード削除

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

主要 action: `LOGIN`, `LOGIN_FAIL`, `PW_CHANGE`, `PW_RESET`, `PW_RESET_REQ`, `PW_HASH`, `HELP_CREATE`, `HELP_APPLY`, `HELP_DECIDE`, `NOTICE_CREATE`, `NOTICE_UPDATE`, `NOTICE_PIN`, `NOTICE_DELETE`, `NOTICE_REACT`, `DOC_CREATE`, `DOC_SUBMIT_MARK`, `EMP_CREATE`, `EMP_UPDATE`, `PROFILE_SELF_UPDATE` 等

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

#### A. 管理者画面から追加（推奨）
1. 管理者でログイン → サイドバー「👥 社員管理」→「＋ 新規追加」
2. 氏名・メール・役職・主店舗・兼務店舗を入力 → 「登録 + 初回ログインメール送信」
3. 自動でメールが届く。本人は初回ログイン時に強制PW変更

#### B. スプレッドシート直編集 + 手動実行（旧方式）
1. 社員マスタに新規行を追加
2. 基本情報を入力（employeeId, fullName, jobType, storeId, email, active=TRUE 等）
3. `tempPassword` 列に初期PWを平文入力（8文字以上）
4. GAS エディタで `hashPendingPasswords` を実行
5. 本人へ初期PWを伝達

#### C. バッチ追加（GASエディタ）
- `seedNewEmployees`: 多人数を一気に登録 + メール送信
- `resendAllPendingWelcomes`: メール送信失敗からの一括復旧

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
| `setupSheets()` | 必要シート（全11シート）を雛形付きで自動生成、既存シートにも欠けているカラムを追加 |
| `authorizeAllScopes()` | OAuth権限承認（Drive/Gmail/Spreadsheet） |
| `seedSampleAdmin()` | サンプル管理者 E001 を投入 |
| `seedSampleStores()` | サンプル店舗 S01/S02/S03 を投入 |
| `seedNewEmployees(actorEmployeeId?)` | 13名分の社員データを一括追加 + 初回ログインメール送信。引数省略時は社員マスタから管理者を自動検出 |
| `resendAllPendingWelcomes(actorEmployeeId?)` | `pwResetRequired=TRUE` の社員全員にPW再発行 + メール再送 |
| `hashPendingPasswords()` | `tempPassword` 列の平文PWをハッシュ化 |
| `createInitialAdmin(id, name, email, pw)` | 任意の初期管理者を作成 |
| `adminResetPassword(token, employeeId, newPw)` | 管理者によるPWリセット |
| `createEmployeeWithEmail(token, payload)` | 社員管理画面から呼ばれる新規追加 + メール送信 API |
| `updateEmployeeProfile(token, payload)` | 社員管理画面から呼ばれる既存社員の編集 API（`masterEdit` 権限） |
| `updateMyProfile(token, payload)` | マイページから呼ばれる本人の基本情報編集 API（ログインユーザー全員） |
| `resendWelcomeEmail(token, targetEmployeeId)` | 社員管理画面から呼ばれるメール再送 API |

---

## 12. 変更履歴サマリ（要件定義書からの変更点）

### v2.7 (2026-05-29)
- **社員管理画面に「編集」機能を追加**：管理者が既存社員の **氏名・メール・役職・主店舗・兼務店舗・在籍状態** をその場で編集可能に（`updateEmployeeProfile`）。
  - 役職を変えると `jobType`（権限）も自動追従。メールは重複チェックあり。パスワード・社員IDは保持し、メール送信もしない。
  - **自分自身を管理者以外の役職に変更することを禁止**（社員管理画面からの自己締め出し防止）。
- **マイページに「基本情報の自己編集」機能を追加**：本人が **氏名・生年月日・メール・入社日** を自由に変更可能に（`updateMyProfile`、ログインユーザー全員）。
  - **役職・所属店舗は自己編集の対象外**（権限の自己昇格・所属の勝手な変更を防止。変更は管理者へ依頼）。
- 監査ログに `EMP_UPDATE` / `PROFILE_SELF_UPDATE` を追加。

### v2.6.1 (2026-05-29)
- **白画面（ホワイトアウト）バグを修正**：起動直後に `Uncaught SyntaxError: Unexpected token 'class'` が発生し、ログイン画面すら表示されない不具合を解消。
  - 原因：`Client.html` の `driveImageUrl_`（Drive サムネイルURL生成）にあったテンプレートリテラル `` `https://drive.google.com/...` `` の **`//`（スラッシュ2連）が行コメントの開始と誤認**され、URL以降が削除 → 文字列が閉じられず、後続コード全体を巻き込んで構文エラーになっていた。
  - 対策：URLを `'https:' + slash + slash + 'drive.google.com/...'` と組み立て、**ソース上に `//` を一切書かない**形に変更。コメント除去処理が挟まっても壊れない。
- **コーディング上の注意**：文字列・テンプレートリテラル内に `//`（特に URL の `https://`）を直接書かないこと。

### v2.6 (2026-05-25)
- **社員管理画面（⑥）を新設**：管理者のみアクセス可能なサイドバー項目を追加
- **新規社員追加 + 初回ログインメール自動送信**：フォームから登録するだけで初期PWをメール送信
- **役職を表示名 (`positionLabel`) と権限 (`jobType`) の2層構造に変更**：
  - 部長 / 室長 → `jobType=管理者` 扱い
  - サブマネージャー → `jobType=店長` 扱い
- **兼務店舗対応**：社員マスタに `secondaryStoreIds` 列を追加。お知らせの閲覧範囲・「自店舗向け」分類が主店舗 + 兼務店舗で判定される
- **メール送信ライブラリを `GmailApp` → `MailApp` に変更**：軽量スコープ (`script.send_mail`) で動くため OAuth 承認が簡単に
- `seedNewEmployees` / `resendAllPendingWelcomes` バッチ関数を追加
- `ensureColumns_` で既存シートに新カラムを自動追加（後方互換マイグレーション）

### v2.1 以前
- 店長権限を管理者と同等に拡張（PWリセットのみ管理者専用）
- 店長もヘルプに立候補可能に（管理機能と立候補機能を併用できる）
- ヘルプ募集ページに 📆 Googleカレンダー導線を追加
- お知らせをスコープ別（ピン留め/全社/自店舗/他店舗）に自動グルーピング、スコープタグ表示
- お知らせに固定5種のリアクション機能を追加（✅👍🙏👀🎉、押下者一覧を全員に公開）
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

**最終更新**: 2026-05-29
**バージョン**: 2.7
