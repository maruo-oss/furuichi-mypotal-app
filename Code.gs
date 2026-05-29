/**
 * 社内マイポータル — サーバーサイド一式
 *
 * GAS エディタに「Code.gs」としてそのまま貼り付けてください。
 * HTML は Index.html / Styles.html / Client.html の 3ファイルに分かれています。
 *
 * 初期セットアップ:
 *   1) スプレッドシート/Driveフォルダ/Googleフォームを用意
 *   2) スクリプトプロパティに SPREADSHEET_ID / GOOGLE_FORM_URL / DRIVE_FOLDER_ID を登録
 *   3) エディタから setupSheets() を実行（8シート雛形を自動作成）
 *   4) エディタから createInitialAdmin('E001','山田管理','admin@example.com','Passw0rd!') を実行
 *   5) Stores シートに店舗を登録
 *   6) 「デプロイ → ウェブアプリ」→ アクセス: 全員（匿名）、実行: 自分、でデプロイ
 */

/* ===========================================================================
 *  1. 定数 / 共通ユーティリティ
 * =========================================================================== */

const SHEET = {
  EMPLOYEES: '社員マスタ',
  STORES: 'Stores',
  HELP_REQUESTS: 'HelpRequests',
  HELP_APPLICATIONS: 'HelpApplications',
  NOTICES: 'Notices',
  NOTICE_COMMENTS: 'NoticeComments',
  NOTICE_READS: 'NoticeReads',
  NOTICE_REACTIONS: 'NoticeReactions',
  DOCUMENTS: '書類マスタ',
  SUBMISSIONS: '提出記録',
  AUDIT_LOG: 'AuditLog'
};

const HEADERS = {
  '社員マスタ': [
    'employeeId','passwordHash','salt','fullName','birthDate','storeId',
    'jobType','roleFlagsJson','email','active','hireDate','leaveDate',
    'pwResetRequired','tempPassword','updatedAt',
    // ↓ 2026-05 追加: 役職表示名 と 兼務店舗（JSON配列）
    'positionLabel','secondaryStoreIds'
  ],
  Stores: ['storeId','storeName'],
  HelpRequests: ['requestId','storeId','postedBy','helpDate','startTime','endTime','requiredCount','description','status','createdAt'],
  HelpApplications: ['applicationId','requestId','applicantId','status','appliedAt','decidedAt'],
  Notices: ['noticeId','title','body','scope','postedBy','attachmentUrls','pinned','createdAt','updatedAt'],
  NoticeComments: ['commentId','noticeId','authorId','body','createdAt'],
  NoticeReads: ['noticeId','employeeId','readAt'],
  NoticeReactions: ['reactionId','noticeId','employeeId','emoji','createdAt'],
  '書類マスタ': ['documentId','name','description','dueDate','targetJobTypes','active','createdAt','updatedAt'],
  '提出記録': ['submissionId','documentId','employeeId','status','confirmedAt','confirmedBy','note'],
  AuditLog: ['timestamp','actor','action','target','detail']
};

const PROP = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  GOOGLE_FORM_URL: 'GOOGLE_FORM_URL',
  DRIVE_FOLDER_ID: 'DRIVE_FOLDER_ID'
};

const JOB = {
  ADMIN: '管理者',
  MANAGER: '店長',
  STAFF: '正社員',
  PARTTIME: 'アルバイト'
};

/**
 * 役職（表示名）→ 権限(jobType) の対応。
 * 役職は表示用ラベルとして自由に増やし、権限判定は jobType を見る方針。
 *  - 部長 / 室長 は 管理者扱い
 *  - サブマネージャー は 店長扱い
 */
const POSITION_LABELS = [
  '管理者', '部長', '室長',
  '店長', 'サブマネージャー',
  '正社員', 'アルバイト', 'その他'
];

const POSITION_TO_JOB = {
  '管理者': JOB.ADMIN,
  '部長': JOB.ADMIN,
  '室長': JOB.ADMIN,
  '店長': JOB.MANAGER,
  'サブマネージャー': JOB.MANAGER,
  '正社員': JOB.STAFF,
  'アルバイト': JOB.PARTTIME,
  'その他': JOB.STAFF
};

const SESSION_TTL_SEC = 21600; // 6時間
const SESSION_CACHE_PREFIX = 'sess:';
const MIN_PW_LENGTH = 8;
const PW_RESET_COOLDOWN_SEC = 60;
const PW_RESET_CACHE_PREFIX = 'pwreset:';
const NOTICE_MAX_ATTACHMENTS = 5;
const NOTICE_MAX_ATTACHMENT_TOTAL_BYTES = 20 * 1024 * 1024;

/** お知らせリアクションで使用できる絵文字（固定セット） */
const NOTICE_REACTION_EMOJIS = ['✅', '👍', '🙏', '👀', '🎉'];

function getProp_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

function getSpreadsheet_() {
  const id = getProp_(PROP.SPREADSHEET_ID);
  if (!id) throw new Error('SPREADSHEET_ID が未設定です。スクリプトプロパティを設定してください');
  return SpreadsheetApp.openById(id);
}

function getSheet_(name) {
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const headers = HEADERS[name];
  if (headers && sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function readAll_(name) {
  const sh = getSheet_(name);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0];
  return values.slice(1).map(row => rowToObj_(headers, row));
}

/**
 * 既存シートに HEADERS[name] にあるが現在のシートヘッダに無い列を末尾に追加する。
 * 既にデータが入っている運用中シートに新カラムを足すための後方互換マイグレーション。
 * setupSheets() と社員系オペレーションの先頭で安全に呼べる。
 */
function ensureColumns_(name) {
  const want = HEADERS[name];
  if (!want) return;
  const sh = getSheet_(name);
  const lastCol = Math.max(sh.getLastColumn(), 1);
  const existing = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  const missing = want.filter(h => existing.indexOf(h) < 0 && h !== '');
  if (missing.length === 0) return;
  sh.getRange(1, lastCol + 1, 1, missing.length)
    .setValues([missing])
    .setFontWeight('bold');
}

function rowToObj_(headers, row) {
  const o = {};
  headers.forEach((h, i) => { o[h] = row[i]; });
  return o;
}

function objToRow_(headers, obj) {
  return headers.map(h => (obj[h] === undefined ? '' : obj[h]));
}

function findRow_(name, predicate) {
  const sh = getSheet_(name);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return null;
  const headers = values[0];
  for (let i = 1; i < values.length; i++) {
    const obj = rowToObj_(headers, values[i]);
    if (predicate(obj)) {
      return { sheet: sh, headers, rowIndex: i + 1, obj };
    }
  }
  return null;
}

function appendObj_(name, obj) {
  const sh = getSheet_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(objToRow_(headers, obj));
}

function updateRow_(name, rowIndex, obj) {
  const sh = getSheet_(name);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(rowIndex, 1, 1, headers.length).setValues([objToRow_(headers, obj)]);
}

/** predicate にマッチする全行を削除（下から削除してインデックスずれを防ぐ） */
function deleteRowsWhere_(name, predicate) {
  const sh = getSheet_(name);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return 0;
  const headers = values[0];
  let count = 0;
  for (let i = values.length - 1; i >= 1; i--) {
    if (predicate(rowToObj_(headers, values[i]))) {
      sh.deleteRow(i + 1);
      count++;
    }
  }
  return count;
}

function audit_(actor, action, target, detail) {
  try {
    appendObj_(SHEET.AUDIT_LOG, {
      timestamp: new Date(),
      actor: actor || '',
      action: action || '',
      target: target || '',
      detail: typeof detail === 'string' ? detail : JSON.stringify(detail || {})
    });
  } catch (e) {
    console.error('audit failed', e);
  }
}

function ok_(data)  { return { ok: true,  data: data || null }; }
function err_(code, message) { return { ok: false, error: { code, message } }; }

function safeEquals_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function uuid_() { return Utilities.getUuid(); }

function toIsoDate_(d) {
  if (!d) return '';
  const dt = (d instanceof Date) ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  return Utilities.formatDate(dt, 'Asia/Tokyo', 'yyyy-MM-dd');
}

function toIsoDateTime_(d) {
  if (!d) return '';
  const dt = (d instanceof Date) ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  return Utilities.formatDate(dt, 'Asia/Tokyo', "yyyy-MM-dd'T'HH:mm:ss");
}

/** 初期セットアップ用: 各シートを雛形付きで作成し、欠けているカラムを追加 */
function setupSheets() {
  Object.values(SHEET).forEach(n => {
    getSheet_(n);
    ensureColumns_(n);
  });
  return 'Sheets ready: ' + Object.values(SHEET).join(', ');
}

/**
 * エディタから手動実行: Drive / Gmail / Spreadsheet の OAuth 権限を一括で承認する。
 * 新しい外部APIを使うコードを追加したあとに「アクセスが拒否されました」エラーが
 * 出た場合、この関数をエディタで一度実行して同意画面に承認すれば解消される。
 */
function authorizeAllScopes() {
  const results = [];
  // Spreadsheet
  try {
    const ss = getSpreadsheet_();
    results.push(`✓ Spreadsheet: ${ss.getName()}`);
  } catch (e) { results.push(`✗ Spreadsheet: ${e}`); }

  // Drive
  try {
    const folderId = getProp_(PROP.DRIVE_FOLDER_ID);
    if (!folderId) {
      results.push('✗ Drive: DRIVE_FOLDER_ID が未設定');
    } else {
      const folder = DriveApp.getFolderById(folderId);
      const testBlob = Utilities.newBlob('test', 'text/plain', '_auth_test.txt');
      const file = folder.createFile(testBlob);
      file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
      file.setTrashed(true);
      results.push(`✓ Drive: フォルダ "${folder.getName()}" に書き込み・共有設定OK`);
    }
  } catch (e) { results.push(`✗ Drive: ${e}`); }

  // Gmail (送信権限の確認のみ。実際の送信はしない)
  try {
    const quota = MailApp.getRemainingDailyQuota();
    results.push(`✓ Gmail: 本日の残り送信枠 ${quota} 通`);
  } catch (e) { results.push(`✗ Gmail: ${e}`); }

  const msg = results.join('\n');
  console.log(msg);
  return msg;
}

/* ===========================================================================
 *  2. 権限（ロール / 権限フラグ）
 * =========================================================================== */

function defaultFlagsForJob_(jobType) {
  if (jobType === JOB.ADMIN || jobType === JOB.MANAGER) {
    return {
      masterEdit: true,
      helpPost: true,
      noticePost: true,
      requestView: true,
      commentPost: true
    };
  }
  // 正社員 / アルバイト / その他
  return {
    masterEdit: false,
    helpPost: false,
    noticePost: false,
    requestView: false,
    commentPost: true
  };
}

function parseFlags_(roleFlagsJson) {
  if (!roleFlagsJson) return {};
  try { return JSON.parse(roleFlagsJson) || {}; }
  catch (e) { return {}; }
}

function effectiveFlags_(employee) {
  const defaults = defaultFlagsForJob_(employee.jobType);
  const override = parseFlags_(employee.roleFlagsJson);
  const merged = Object.assign({}, defaults, override);
  // masterEdit は管理者・店長のみ。roleFlagsJson での昇格は無効化。
  merged.masterEdit = (employee.jobType === JOB.ADMIN || employee.jobType === JOB.MANAGER);
  return merged;
}

function isAdminJob_(employee) {
  return !!employee && employee.jobType === JOB.ADMIN;
}

function can_(employee, key) {
  return !!effectiveFlags_(employee)[key];
}

/**
 * employee が紐づく全店舗ID（主店舗 + 兼務店舗）を返す。
 * secondaryStoreIds は JSON 配列文字列で保存。パース失敗時は空配列扱い。
 */
function parseStoreIdsField_(jsonStr) {
  if (!jsonStr) return [];
  try {
    const arr = JSON.parse(jsonStr);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch (_) {
    return [];
  }
}

function getEmployeeStoreIds_(employee) {
  if (!employee) return [];
  const primary = employee.storeId ? [String(employee.storeId)] : [];
  const secondary = parseStoreIdsField_(employee.secondaryStoreIds);
  const all = primary.concat(secondary);
  return Array.from(new Set(all)).filter(Boolean);
}

function isStoreAssignedToEmployee_(employee, storeId) {
  return getEmployeeStoreIds_(employee).indexOf(String(storeId)) >= 0;
}

/* ===========================================================================
 *  3. 認証・セッション
 * =========================================================================== */

function hashPassword_(password, salt) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    password + ':' + salt,
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(bytes);
}

function generateSalt_() {
  return Utilities.base64Encode(Utilities.getUuid() + ':' + new Date().getTime());
}

function generateToken_() {
  return Utilities.base64EncodeWebSafe(Utilities.getUuid() + ':' + Utilities.getUuid())
    .replace(/=+$/, '');
}

/** 公開: ログイン */
function login(employeeId, password) {
  try {
    if (!employeeId || !password) return err_('INVALID', 'ID と パスワードを入力してください');
    const found = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(employeeId));
    if (!found) {
      audit_(employeeId, 'LOGIN_FAIL', '', 'not found');
      return err_('UNAUTHORIZED', 'ID またはパスワードが違います');
    }
    const emp = found.obj;
    if (emp.active === false) {
      audit_(employeeId, 'LOGIN_FAIL', '', 'inactive');
      return err_('UNAUTHORIZED', '無効なアカウントです');
    }
    const hash = hashPassword_(password, emp.salt);
    if (!safeEquals_(String(emp.passwordHash), hash)) {
      audit_(employeeId, 'LOGIN_FAIL', '', 'bad password');
      return err_('UNAUTHORIZED', 'ID またはパスワードが違います');
    }

    const token = generateToken_();
    CacheService.getScriptCache().put(
      SESSION_CACHE_PREFIX + token,
      String(emp.employeeId),
      SESSION_TTL_SEC
    );

    audit_(employeeId, 'LOGIN', '', '');
    return ok_({
      token: token,
      pwResetRequired: !!emp.pwResetRequired,
      profile: buildProfile_(emp)
    });
  } catch (e) {
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** 公開: ログアウト */
function logout(token) {
  if (token) CacheService.getScriptCache().remove(SESSION_CACHE_PREFIX + token);
  return ok_();
}

/** 公開: セッション有効性チェック（サニタイズ済みプロフィールを返す） */
function validateSession(token) {
  try {
    const info = lookupSession_(token);
    return ok_({ profile: buildProfile_(info.employee) });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    return err_('INTERNAL', String(e));
  }
}

/** 内部: トークンから従業員行（フル）を取得。失敗時は throw */
function lookupSession_(token) {
  if (!token) throw { code: 'UNAUTHORIZED', message: '未ログインです' };
  const employeeId = CacheService.getScriptCache().get(SESSION_CACHE_PREFIX + token);
  if (!employeeId) throw { code: 'UNAUTHORIZED', message: 'セッションが切れました。再ログインしてください' };
  const found = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(employeeId));
  if (!found || found.obj.active === false) throw { code: 'UNAUTHORIZED', message: 'アカウントが無効です' };
  CacheService.getScriptCache().put(
    SESSION_CACHE_PREFIX + token, String(employeeId), SESSION_TTL_SEC);
  return { employee: found.obj, row: found };
}

function requireAuth_(token) {
  return lookupSession_(token);
}

function requirePerm_(token, key) {
  const { employee } = requireAuth_(token);
  if (!can_(employee, key)) {
    throw { code: 'FORBIDDEN', message: '権限がありません' };
  }
  return employee;
}

/** 公開: 本人によるパスワード変更 */
function changePassword(token, oldPassword, newPassword) {
  try {
    const { employee, row } = requireAuth_(token);
    if (!newPassword || String(newPassword).length < MIN_PW_LENGTH) {
      return err_('INVALID', `新しいパスワードは${MIN_PW_LENGTH}文字以上で設定してください`);
    }
    const oldHash = hashPassword_(oldPassword || '', employee.salt);
    if (!safeEquals_(String(employee.passwordHash), oldHash)) {
      return err_('INVALID', '現在のパスワードが違います');
    }
    const newSalt = generateSalt_();
    const updated = Object.assign({}, employee, {
      salt: newSalt,
      passwordHash: hashPassword_(newPassword, newSalt),
      pwResetRequired: false,
      updatedAt: new Date()
    });
    updateRow_(SHEET.EMPLOYEES, row.rowIndex, updated);
    audit_(employee.employeeId, 'PW_CHANGE', employee.employeeId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** 公開: 管理者によるパスワードリセット */
function adminResetPassword(token, targetEmployeeId, newPassword) {
  try {
    const { employee: actor } = requireAuth_(token);
    if (!isAdminJob_(actor)) {
      throw { code: 'FORBIDDEN', message: 'パスワードリセットは管理者のみ操作できます' };
    }
    if (!newPassword || String(newPassword).length < MIN_PW_LENGTH) {
      return err_('INVALID', `新しいパスワードは${MIN_PW_LENGTH}文字以上で設定してください`);
    }
    const found = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(targetEmployeeId));
    if (!found) return err_('NOT_FOUND', '対象従業員が見つかりません');
    const salt = generateSalt_();
    const updated = Object.assign({}, found.obj, {
      salt: salt,
      passwordHash: hashPassword_(newPassword, salt),
      pwResetRequired: true,
      updatedAt: new Date()
    });
    updateRow_(SHEET.EMPLOYEES, found.rowIndex, updated);
    audit_(actor.employeeId, 'PW_RESET', targetEmployeeId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/**
 * 公開: パスワードリセット要求（ログイン画面の「忘れた方」用）
 * 社員IDから該当者を検索し、active であれば一時パスワードを生成して
 * 登録メールアドレスへ送信。社員マスタの passwordHash/salt を更新し
 * pwResetRequired=TRUE をセットして次回ログイン時に強制変更させる。
 *
 * セキュリティ:
 *   - 同一社員IDからのリクエストは PW_RESET_COOLDOWN_SEC 秒間ブロック
 *   - 失敗理由は AuditLog に記録
 */
function requestPasswordReset(employeeId) {
  try {
    if (!employeeId) return err_('INVALID', '社員IDを入力してください');
    const idStr = String(employeeId).trim();

    const cache = CacheService.getScriptCache();
    const cooldownKey = PW_RESET_CACHE_PREFIX + idStr;
    if (cache.get(cooldownKey)) {
      return err_('BUSY', `前回のリクエストから${PW_RESET_COOLDOWN_SEC}秒経っていません。しばらくしてからお試しください`);
    }

    const found = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === idStr);
    if (!found) {
      audit_(idStr, 'PW_RESET_REQ', '', 'not found');
      return err_('NOT_FOUND', '社員IDが見つかりません');
    }
    if (found.obj.active === false) {
      audit_(idStr, 'PW_RESET_REQ', idStr, 'inactive');
      return err_('FORBIDDEN', 'このアカウントは無効化されています。管理者にお問い合わせください');
    }
    if (!found.obj.email) {
      audit_(idStr, 'PW_RESET_REQ', idStr, 'no email');
      return err_('INVALID', 'メールアドレスが登録されていません。管理者にお問い合わせください');
    }

    const tempPw = generateTempPassword_();
    const salt = generateSalt_();
    updateRow_(SHEET.EMPLOYEES, found.rowIndex, Object.assign({}, found.obj, {
      passwordHash: hashPassword_(tempPw, salt),
      salt: salt,
      pwResetRequired: true,
      updatedAt: new Date()
    }));

    try {
      const url = ScriptApp.getService().getUrl();
      MailApp.sendEmail(
        found.obj.email,
        '[マイポータル] パスワードリセットのお知らせ',
        `${found.obj.fullName} 様\n\n` +
        `マイポータルのパスワードリセット要求を受け付けました。\n` +
        `下記の一時パスワードでログインし、新しいパスワードを設定してください。\n\n` +
        `■社員ID: ${found.obj.employeeId}\n` +
        `■一時パスワード: ${tempPw}\n\n` +
        `※この一時パスワードはログイン直後の変更で無効になります。\n` +
        `※心当たりがない場合は、第三者によるリクエストの可能性があるため、` +
        `すぐに管理者へご連絡ください。\n\n` +
        `▼ログインURL\n${url}\n`
      );
    } catch (mailErr) {
      console.error('mail send failed', mailErr);
      audit_(idStr, 'PW_RESET_REQ', idStr, 'mail failed: ' + mailErr);
      return err_('INTERNAL', 'メール送信に失敗しました。管理者にお問い合わせください');
    }

    cache.put(cooldownKey, '1', PW_RESET_COOLDOWN_SEC);
    audit_(idStr, 'PW_RESET_REQ', idStr, 'sent');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** 紛らわしい文字を除いた英数字10文字の一時パスワード */
function generateTempPassword_() {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const uuid = Utilities.getUuid().replace(/-/g, '');
  let pw = '';
  for (let i = 0; i < 10; i++) {
    const idx = parseInt(uuid.charAt(i * 2) + uuid.charAt(i * 2 + 1), 16) % charset.length;
    pw += charset.charAt(idx);
  }
  return pw;
}

/** エディタから手動実行: 初期管理者を作成 */
function createInitialAdmin(employeeId, fullName, email, initialPassword) {
  const exists = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(employeeId));
  if (exists) throw new Error('既に同じ employeeId が存在します');
  const salt = generateSalt_();
  appendObj_(SHEET.EMPLOYEES, {
    employeeId, passwordHash: hashPassword_(initialPassword, salt), salt,
    fullName, birthDate: '', storeId: '',
    jobType: JOB.ADMIN,
    roleFlagsJson: JSON.stringify({ masterEdit: true, noticePost: true, commentPost: true }),
    email, active: true, hireDate: new Date(), leaveDate: '',
    pwResetRequired: true, updatedAt: new Date()
  });
  audit_('SYSTEM', 'CREATE_ADMIN', employeeId, '');
  return '初期管理者を作成しました: ' + employeeId;
}

/**
 * エディタから手動実行: Employees シートの tempPassword 列に値が入っている行を
 * 検出し、SHA-256 + salt でハッシュ化して passwordHash / salt 列に書き込む。
 * 処理済みの行は tempPassword を空にし、pwResetRequired=true をセットして
 * 次回ログイン時の強制変更を有効にする。
 *
 * 運用フロー:
 *   1. Employees シートに行を追加（または既存行のパスワードをリセット）
 *   2. tempPassword 列に初期パスワードを平文で入力（8文字以上）
 *   3. GAS エディタで本関数を実行
 *   4. ログで処理件数を確認、シート上で tempPassword が空になっていることを確認
 */
function hashPendingPasswords() {
  const sh = getSheet_(SHEET.EMPLOYEES);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return '対象なし（Employees シートが空です）';
  const headers = values[0];
  const tempIdx = headers.indexOf('tempPassword');
  if (tempIdx < 0) {
    throw new Error('tempPassword 列が見つかりません。Employees シートのヘッダに tempPassword を追加するか、setupSheets() で再生成してください');
  }

  let processed = 0;
  const errors = [];
  for (let i = 1; i < values.length; i++) {
    const tempPw = values[i][tempIdx];
    if (tempPw === '' || tempPw === null || tempPw === undefined) continue;

    const obj = rowToObj_(headers, values[i]);
    if (!obj.employeeId) {
      errors.push(`row ${i + 1}: employeeId が空のためスキップ`);
      continue;
    }
    const pwStr = String(tempPw);
    if (pwStr.length < MIN_PW_LENGTH) {
      errors.push(`${obj.employeeId}: パスワードは ${MIN_PW_LENGTH} 文字以上必要です`);
      continue;
    }

    const salt = generateSalt_();
    const updated = Object.assign({}, obj, {
      passwordHash: hashPassword_(pwStr, salt),
      salt: salt,
      pwResetRequired: true,
      tempPassword: '',
      updatedAt: new Date()
    });
    updateRow_(SHEET.EMPLOYEES, i + 1, updated);
    audit_('SYSTEM', 'PW_HASH', obj.employeeId, 'tempPassword をハッシュ化');
    processed++;
  }

  const msg = `処理完了: ${processed} 件をハッシュ化しました`
    + (errors.length ? `\n[警告] ${errors.length} 件:\n  - ` + errors.join('\n  - ') : '');
  console.log(msg);
  return msg;
}

/**
 * エディタから手動実行: 動作確認用のサンプル管理者を1名だけ社員マスタに追加する。
 *   employeeId: E001
 *   氏名: 山田 管理
 *   メール: admin@example.com
 *   初期PW: ChangeMe2026!（pwResetRequired=TRUE のため初回ログインで変更必須）
 * 既に E001 が存在する場合は何もしない（重複追加防止）。
 */
function seedSampleAdmin() {
  const id = 'E001';
  const pw = 'ChangeMe2026!';
  const exists = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(id));
  if (exists) {
    const msg = `既に ${id} が存在するためスキップしました`;
    console.log(msg);
    return msg;
  }
  createInitialAdmin(id, '山田 管理', 'admin@example.com', pw);
  const msg = `サンプル管理者を追加しました: employeeId=${id} / 初期PW=${pw}`;
  console.log(msg);
  return msg;
}

/**
 * エディタから手動実行: 動作確認用のサンプル店舗を3件、店舗マスタに追加する。
 *   S01 / 本店
 *   S02 / 渋谷店
 *   S03 / 新宿店
 * 既に同じ storeId がある行は重複追加せずスキップする。
 */
function seedSampleStores() {
  const samples = [
    { storeId: 'S01', storeName: '本店' },
    { storeId: 'S02', storeName: '渋谷店' },
    { storeId: 'S03', storeName: '新宿店' }
  ];
  const existing = readAll_(SHEET.STORES);
  const existingIds = existing.map(s => String(s.storeId));

  let added = 0;
  const skipped = [];
  samples.forEach(s => {
    if (existingIds.indexOf(s.storeId) >= 0) {
      skipped.push(s.storeId);
      return;
    }
    appendObj_(SHEET.STORES, s);
    added++;
  });

  audit_('SYSTEM', 'SEED_STORES', '', `added=${added} skipped=${skipped.length}`);
  const msg = `店舗マスタに ${added} 件追加しました`
    + (skipped.length ? `（既存スキップ: ${skipped.join(', ')}）` : '');
  console.log(msg);
  return msg;
}

/**
 * エディタから手動実行: サブマネージャー/店長/部長/室長 計13名を一括追加。
 *
 * 使い方:
 *   1) 店舗マスタ(Stores)に下記の店舗名が登録済みであること
 *      松島店, 金光店, 中島店, 水島店, AM倉敷店, AM四條畷店,
 *      AM岡山店, ボートレース児島店, 堀南店, 富井工場, めん工房, 経営企画室
 *   2) GAS エディタで seedNewEmployees('E001') のように管理者の employeeId を渡して実行
 *   3) 既にメールが登録済みの行はスキップされる
 *   4) 13通の初回ログインメールが各人へ送られる
 */
function seedNewEmployees(actorEmployeeId) {
  // GASエディタの「実行」ボタンは引数を渡せないので、未指定の場合は
  // 社員マスタから最初のアクティブな管理者を自動検出する。
  if (!actorEmployeeId) {
    const admins = readAll_(SHEET.EMPLOYEES).filter(e =>
      e.jobType === JOB.ADMIN && e.active !== false);
    if (admins.length === 0) {
      throw new Error('社員マスタに管理者(jobType=管理者)が存在しません。先に createInitialAdmin(...) などで管理者を作成してください');
    }
    actorEmployeeId = admins[0].employeeId;
    console.log('actorEmployeeId が未指定のため、自動選択しました: ' + actorEmployeeId);
  }
  const actorFound = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(actorEmployeeId));
  if (!actorFound) throw new Error('actor employeeId が社員マスタに見つかりません: ' + actorEmployeeId);

  ensureColumns_(SHEET.EMPLOYEES);

  const stores = readAll_(SHEET.STORES);
  const nameToId = {};
  stores.forEach(s => { nameToId[String(s.storeName)] = String(s.storeId); });

  function ids(names) {
    return names.map(n => {
      const id = nameToId[n];
      if (!id) throw new Error('店舗が未登録: ' + n + '（先に Stores シートに追加してください）');
      return id;
    });
  }

  const NEW = [
    // サブマネージャー（権限は店長扱い）
    { positionLabel: 'サブマネージャー', fullName: '大原 健一',      email: 'k.ohara@marubu.com',     stores: ['松島店', '金光店'] },
    { positionLabel: 'サブマネージャー', fullName: '栗坂 つばさ',    email: 't.kurisaka@marubu.com',  stores: ['中島店', '水島店'] },
    { positionLabel: 'サブマネージャー', fullName: '佐々木 大輔',    email: 'd.sasaki@marubu.com',    stores: ['AM倉敷店', 'AM四條畷店'] },
    // 店長
    { positionLabel: '店長',           fullName: '坂本 達也',      email: 't.sakamoto@marubu.com',  stores: ['堀南店'] },
    { positionLabel: '店長',           fullName: '永尾 龍徳',      email: 't.nagao@marubu.com',     stores: ['水島店'] },
    { positionLabel: '店長',           fullName: '大下 愛',        email: 'm.shimizu@marubu.com',   stores: ['松島店'] },
    { positionLabel: '店長',           fullName: '延原 敬高',      email: 'n.nobuhara@marubu.com',  stores: ['AM岡山店'] },
    { positionLabel: '店長',           fullName: '徳永 真代',      email: 'm.tokunaga@marubu.com',  stores: ['ボートレース児島店'] },
    { positionLabel: '店長',           fullName: '田村 晴',        email: 's.tamura@marubu.com',    stores: ['中島店'] },
    { positionLabel: '店長',           fullName: '辻本 一輝',      email: 'k.tsujimoto@marubu.com', stores: ['AM四條畷店'] },
    // 部長 / 室長（権限は管理者扱い）
    { positionLabel: '部長',           fullName: '西中 辰哉',      email: 't.nishinaka@marubu.com', stores: ['富井工場'] },
    { positionLabel: '部長',           fullName: '杉本 哲也',      email: 't.sugimoto@marubu.com',  stores: ['めん工房'] },
    { positionLabel: '室長',           fullName: '宮田 淳',        email: 'j.miyata@marubu.com',    stores: ['経営企画室'] }
  ];

  const existing = readAll_(SHEET.EMPLOYEES);
  const existingEmails = existing.map(e => String(e.email || '').toLowerCase());

  const results = [];
  NEW.forEach(person => {
    const emailLower = person.email.toLowerCase();
    if (existingEmails.indexOf(emailLower) >= 0) {
      results.push(`SKIP  ${person.fullName} <${person.email}>（既存）`);
      return;
    }
    try {
      const storeIds = ids(person.stores);
      const primary = storeIds[0];
      const secondary = storeIds.slice(1);
      const newId = generateNextEmployeeId_();
      const tempPw = generateTempPassword_();
      const salt = generateSalt_();
      const jobType = POSITION_TO_JOB[person.positionLabel] || JOB.STAFF;
      appendObj_(SHEET.EMPLOYEES, {
        employeeId: newId,
        passwordHash: hashPassword_(tempPw, salt),
        salt: salt,
        fullName: person.fullName,
        birthDate: '',
        storeId: primary,
        jobType: jobType,
        roleFlagsJson: '',
        email: person.email,
        active: true,
        hireDate: new Date(),
        leaveDate: '',
        pwResetRequired: true,
        tempPassword: '',
        updatedAt: new Date(),
        positionLabel: person.positionLabel,
        secondaryStoreIds: secondary.length ? JSON.stringify(secondary) : ''
      });
      existingEmails.push(emailLower);
      audit_(actorFound.obj.employeeId, 'EMP_CREATE', newId, 'seedNewEmployees ' + person.positionLabel);

      try {
        sendWelcomeEmail_(person.fullName, person.email, newId, tempPw);
        results.push(`OK    ${newId} ${person.fullName} <${person.email}> ← ${person.positionLabel}`);
      } catch (mailErr) {
        audit_(actorFound.obj.employeeId, 'EMP_CREATE_MAIL_FAIL', newId, String(mailErr));
        results.push(`MAIL? ${newId} ${person.fullName} ← 登録できましたがメール送信失敗: ${mailErr}`);
      }
    } catch (e) {
      results.push(`FAIL  ${person.fullName} <${person.email}>: ${e}`);
    }
  });

  const msg = results.join('\n');
  console.log(msg);
  return msg;
}

function buildProfile_(emp) {
  return {
    employeeId: emp.employeeId,
    fullName: emp.fullName,
    birthDate: toIsoDate_(emp.birthDate),
    storeId: emp.storeId,
    secondaryStoreIds: parseStoreIdsField_(emp.secondaryStoreIds),
    positionLabel: emp.positionLabel || '',
    jobType: emp.jobType,
    email: emp.email,
    pwResetRequired: !!emp.pwResetRequired,
    flags: effectiveFlags_(emp)
  };
}

/* ===========================================================================
 *  4. エントリポイント（doGet / include）
 * =========================================================================== */

function doGet(e) {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('社内マイポータル')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1.0')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* ===========================================================================
 *  5. ① Top画面
 * =========================================================================== */

function getMyProfile(token) {
  try {
    const { employee } = requireAuth_(token);
    const storeRow = employee.storeId
      ? findRow_(SHEET.STORES, o => String(o.storeId) === String(employee.storeId))
      : null;
    return ok_({
      employeeId: employee.employeeId,
      fullName: employee.fullName,
      birthDate: toIsoDate_(employee.birthDate),
      storeId: employee.storeId,
      storeName: storeRow ? storeRow.obj.storeName : '',
      jobType: employee.jobType,
      email: employee.email,
      hireDate: toIsoDate_(employee.hireDate),
      flags: effectiveFlags_(employee),
      pendingDocumentsCount: countMyPending_(employee)
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/**
 * 本人が自分の基本情報（氏名・生年月日・メール・入社日）を変更する。
 * ログインしていれば誰でも自分の情報を編集できる。
 * 役職(jobType)・所属店舗・権限・パスワードは変更できない（権限の自己昇格を防止）。
 */
function updateMyProfile(token, payload) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です。しばらくお待ちください');
    const { employee } = requireAuth_(token);
    if (!payload) return err_('INVALID', 'payload がありません');

    const fullName = String(payload.fullName || '').trim();
    const email = String(payload.email || '').trim();
    if (!fullName) return err_('INVALID', '氏名を入力してください');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err_('INVALID', '有効なメールアドレスを入力してください');
    }

    ensureColumns_(SHEET.EMPLOYEES);
    const myId = String(employee.employeeId);
    const existing = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === myId);
    if (!existing) return err_('NOT_FOUND', '対象の社員が見つかりません');

    const employees = readAll_(SHEET.EMPLOYEES);
    const emailLower = email.toLowerCase();
    if (employees.some(e => String(e.employeeId) !== myId
        && String(e.email || '').toLowerCase() === emailLower)) {
      return err_('CONFLICT', 'このメールアドレスは既に他の社員に登録されています');
    }

    // 変更可能なのは個人情報のみ。役職・店舗・権限・パスワードは保持。
    const merged = Object.assign({}, existing.obj, {
      fullName: fullName,
      email: email,
      birthDate: payload.birthDate ? new Date(payload.birthDate) : '',
      hireDate: payload.hireDate ? new Date(payload.hireDate) : existing.obj.hireDate,
      updatedAt: new Date()
    });

    updateRow_(SHEET.EMPLOYEES, existing.rowIndex, merged);
    audit_(myId, 'PROFILE_SELF_UPDATE', myId, `email=${email}`);

    return ok_({
      employeeId: merged.employeeId,
      fullName: merged.fullName,
      birthDate: toIsoDate_(merged.birthDate),
      email: merged.email,
      hireDate: toIsoDate_(merged.hireDate)
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ===========================================================================
 *  6. ② 要望フォーム（匿名 Googleフォーム URL）
 * =========================================================================== */

function getRequestFormUrl(token) {
  try {
    requireAuth_(token);
    const url = getProp_(PROP.GOOGLE_FORM_URL);
    if (!url) return err_('CONFIG', 'GOOGLE_FORM_URL が未設定です');
    const embedUrl = url.indexOf('?') === -1 ? url + '?embedded=true' : url + '&embedded=true';
    return ok_({ url: url, embedUrl: embedUrl });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/* ===========================================================================
 *  7. ③ ヘルプ募集・立候補・採否
 * =========================================================================== */

function listHelpRequests(token) {
  try {
    const { employee } = requireAuth_(token);
    const requests = readAll_(SHEET.HELP_REQUESTS);
    const stores = readAll_(SHEET.STORES);
    const employees = readAll_(SHEET.EMPLOYEES);
    const storeMap = {}; stores.forEach(s => storeMap[s.storeId] = s.storeName);
    const empMap = {}; employees.forEach(e => empMap[e.employeeId] = e.fullName);

    const applications = readAll_(SHEET.HELP_APPLICATIONS);
    // 自分の応募を全ステータス保持（applied/accepted/rejected/canceled）
    const myAppByReq = {};
    applications.forEach(a => {
      if (String(a.applicantId) === String(employee.employeeId)) {
        // canceled は無視、accepted/applied/rejected は保持（accepted優先）
        const existing = myAppByReq[a.requestId];
        if (a.status === 'canceled') return;
        if (!existing || a.status === 'accepted') {
          myAppByReq[a.requestId] = a;
        }
      }
    });

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const list = requests
      .filter(r => r.status === 'open')
      .map(r => {
        const appsForReq = applications.filter(a => String(a.requestId) === String(r.requestId));
        const appliedCount = appsForReq.filter(a => a.status === 'applied').length;
        const acceptedCount = appsForReq.filter(a => a.status === 'accepted').length;
        return {
          requestId: r.requestId,
          storeId: r.storeId,
          storeName: storeMap[r.storeId] || r.storeId,
          postedBy: r.postedBy,
          postedByName: empMap[r.postedBy] || r.postedBy,
          helpDate: toIsoDate_(r.helpDate),
          startTime: r.startTime || '',
          endTime: r.endTime || '',
          requiredCount: Number(r.requiredCount) || 1,
          description: r.description,
          createdAt: toIsoDateTime_(r.createdAt),
          ownByMe: String(r.postedBy) === String(employee.employeeId),
          sameStore: isStoreAssignedToEmployee_(employee, r.storeId),
          appliedByMe: !!(myAppByReq[r.requestId] && (myAppByReq[r.requestId].status === 'applied' || myAppByReq[r.requestId].status === 'accepted')),
          myApplicationId: myAppByReq[r.requestId] ? myAppByReq[r.requestId].applicationId : null,
          myApplicationStatus: myAppByReq[r.requestId] ? myAppByReq[r.requestId].status : null,
          appliedCount: appliedCount,
          acceptedCount: acceptedCount,
          applicationCount: appliedCount + acceptedCount
        };
      })
      .filter(r => {
        const hd = r.helpDate ? new Date(r.helpDate) : null;
        return !hd || hd >= today;
      })
      .sort((a, b) => (a.helpDate < b.helpDate ? -1 : a.helpDate > b.helpDate ? 1 : 0));

    return ok_({ list });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function createHelpRequest(token, payload) {
  try {
    const employee = requirePerm_(token, 'helpPost');
    if (!payload || !payload.helpDate) return err_('INVALID', '日付を入力してください');
    if (!payload.storeId) return err_('INVALID', '店舗を選択してください');

    // 店舗存在チェック
    const storeRow = findRow_(SHEET.STORES, o => String(o.storeId) === String(payload.storeId));
    if (!storeRow) return err_('NOT_FOUND', '指定された店舗が見つかりません');

    // masterEdit を持たない投稿者は自店舗のみ投稿可（通常は店長以上のみ helpPost を持つ）。
    // 管理者・店長は masterEdit を持つので全店舗の募集を投稿できる。
    if (!can_(employee, 'masterEdit')) {
      if (String(payload.storeId) !== String(employee.storeId)) {
        return err_('FORBIDDEN', '自店舗以外の募集は投稿できません');
      }
    }

    const requiredCount = Number(payload.requiredCount) || 1;
    if (requiredCount < 1) return err_('INVALID', '必要人数は1以上で指定してください');

    const row = {
      requestId: uuid_(),
      storeId: payload.storeId,
      postedBy: employee.employeeId,
      helpDate: new Date(payload.helpDate),
      startTime: payload.startTime || '',
      endTime: payload.endTime || '',
      requiredCount: requiredCount,
      description: payload.description || '',
      status: 'open',
      createdAt: new Date()
    };
    appendObj_(SHEET.HELP_REQUESTS, row);
    audit_(employee.employeeId, 'HELP_CREATE', row.requestId, `${payload.storeId} x${requiredCount}`);
    return ok_({ requestId: row.requestId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function closeHelpRequest(token, requestId) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.HELP_REQUESTS, o => String(o.requestId) === String(requestId));
    if (!found) return err_('NOT_FOUND', '募集が見つかりません');
    if (String(found.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '自分の募集のみ締切できます');
    }
    updateRow_(SHEET.HELP_REQUESTS, found.rowIndex, Object.assign({}, found.obj, { status: 'closed' }));
    audit_(employee.employeeId, 'HELP_CLOSE', requestId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function applyHelpRequest(token, requestId) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です。しばらくお待ちください');
    const { employee } = requireAuth_(token);
    const reqRow = findRow_(SHEET.HELP_REQUESTS, o => String(o.requestId) === String(requestId));
    if (!reqRow) return err_('NOT_FOUND', '募集が見つかりません');
    if (reqRow.obj.status !== 'open') return err_('INVALID', 'この募集は既に締切られています');
    if (isAdminJob_(employee)) {
      return err_('INVALID', '管理者は自分でシフト希望を出すことはできません');
    }
    const existing = readAll_(SHEET.HELP_APPLICATIONS).find(a =>
      String(a.requestId) === String(requestId) &&
      String(a.applicantId) === String(employee.employeeId) &&
      (a.status === 'applied' || a.status === 'accepted')
    );
    if (existing) return err_('INVALID', '既に立候補済みです');

    const app = {
      applicationId: uuid_(),
      requestId: requestId,
      applicantId: employee.employeeId,
      status: 'applied',
      appliedAt: new Date(),
      decidedAt: ''
    };
    appendObj_(SHEET.HELP_APPLICATIONS, app);
    audit_(employee.employeeId, 'HELP_APPLY', requestId, '');

    try {
      const poster = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(reqRow.obj.postedBy));
      if (poster && poster.obj.email) {
        const store = findRow_(SHEET.STORES, o => String(o.storeId) === String(employee.storeId));
        const storeName = store ? store.obj.storeName : employee.storeId;
        const url = ScriptApp.getService().getUrl();
        const subject = '[マイポータル] シフト希望が届きました';
        const timeRange = (reqRow.obj.startTime && reqRow.obj.endTime)
          ? `${reqRow.obj.startTime} - ${reqRow.obj.endTime}`
          : (reqRow.obj.startTime || '時間未指定');
        const body =
          `${poster.obj.fullName} 様\n\n` +
          `${employee.fullName}（${storeName}）さんがシフト希望を出しました。\n\n` +
          `■日付: ${toIsoDate_(reqRow.obj.helpDate)}\n` +
          `■時間: ${timeRange}\n` +
          `■内容: ${reqRow.obj.description}\n\n` +
          `マイポータルから採否を決定してください。\n${url}\n`;
        GmailApp.sendEmail(poster.obj.email, subject, body);
      }
    } catch (mailErr) { console.error('mail error', mailErr); }

    return ok_({ applicationId: app.applicationId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function cancelHelpApplication(token, applicationId) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です');
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.HELP_APPLICATIONS, o => String(o.applicationId) === String(applicationId));
    if (!found) return err_('NOT_FOUND', '立候補が見つかりません');
    if (String(found.obj.applicantId) !== String(employee.employeeId)) {
      return err_('FORBIDDEN', '自分の立候補のみ取消できます');
    }
    if (found.obj.status !== 'applied') {
      return err_('INVALID', 'この立候補は取消できません');
    }
    updateRow_(SHEET.HELP_APPLICATIONS, found.rowIndex, Object.assign({}, found.obj, {
      status: 'canceled', decidedAt: new Date()
    }));
    audit_(employee.employeeId, 'HELP_CANCEL', applicationId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function listApplications(token, requestId) {
  try {
    const { employee } = requireAuth_(token);
    const reqRow = findRow_(SHEET.HELP_REQUESTS, o => String(o.requestId) === String(requestId));
    if (!reqRow) return err_('NOT_FOUND', '募集が見つかりません');
    if (String(reqRow.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '自分の募集の立候補のみ閲覧できます');
    }
    const apps = readAll_(SHEET.HELP_APPLICATIONS).filter(a => String(a.requestId) === String(requestId));
    const employees = readAll_(SHEET.EMPLOYEES);
    const stores = readAll_(SHEET.STORES);
    const empMap = {}; employees.forEach(e => empMap[e.employeeId] = e);
    const storeMap = {}; stores.forEach(s => storeMap[s.storeId] = s.storeName);
    const list = apps.map(a => {
      const emp = empMap[a.applicantId] || {};
      return {
        applicationId: a.applicationId,
        applicantId: a.applicantId,
        applicantName: emp.fullName || a.applicantId,
        applicantStore: storeMap[emp.storeId] || '',
        status: a.status,
        appliedAt: toIsoDateTime_(a.appliedAt),
        decidedAt: toIsoDateTime_(a.decidedAt)
      };
    }).sort((a, b) => (a.appliedAt < b.appliedAt ? -1 : 1));
    return ok_({ list });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function decideApplication(token, applicationId, decision) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です');
    if (decision !== 'accepted' && decision !== 'rejected') {
      return err_('INVALID', '採否の値が不正です');
    }
    const { employee } = requireAuth_(token);
    const appRow = findRow_(SHEET.HELP_APPLICATIONS, o => String(o.applicationId) === String(applicationId));
    if (!appRow) return err_('NOT_FOUND', '立候補が見つかりません');
    const reqRow = findRow_(SHEET.HELP_REQUESTS, o => String(o.requestId) === String(appRow.obj.requestId));
    if (!reqRow) return err_('NOT_FOUND', '募集が見つかりません');
    if (String(reqRow.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '自分の募集の立候補のみ採否できます');
    }
    if (appRow.obj.status !== 'applied') {
      return err_('INVALID', 'この立候補は既に処理済みです');
    }
    updateRow_(SHEET.HELP_APPLICATIONS, appRow.rowIndex, Object.assign({}, appRow.obj, {
      status: decision, decidedAt: new Date()
    }));
    audit_(employee.employeeId, 'HELP_DECIDE', applicationId, decision);

    try {
      const applicant = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(appRow.obj.applicantId));
      if (applicant && applicant.obj.email) {
        const store = findRow_(SHEET.STORES, o => String(o.storeId) === String(reqRow.obj.storeId));
        const storeName = store ? store.obj.storeName : reqRow.obj.storeId;
        const subject = decision === 'accepted'
          ? '[マイポータル] シフト採用の連絡'
          : '[マイポータル] シフト不採用の連絡';
        const timeRange = (reqRow.obj.startTime && reqRow.obj.endTime)
          ? `${reqRow.obj.startTime} - ${reqRow.obj.endTime}`
          : (reqRow.obj.startTime || '');
        const body =
          `${applicant.obj.fullName} 様\n\n` +
          `${storeName} のシフト募集（${toIsoDate_(reqRow.obj.helpDate)} ${timeRange}）について、` +
          `${decision === 'accepted' ? '採用' : '不採用'}となりました。\n\n` +
          `${decision === 'accepted' ? '当日よろしくお願いいたします。' : '今回は見送りとなりました。またのご協力をお願いいたします。'}\n`;
        GmailApp.sendEmail(applicant.obj.email, subject, body);
      }
    } catch (mailErr) { console.error('mail error', mailErr); }

    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ===========================================================================
 *  8. ④ お知らせ掲示板
 * =========================================================================== */

function listNotices(token) {
  try {
    const { employee } = requireAuth_(token);
    const notices = readAll_(SHEET.NOTICES);
    const employees = readAll_(SHEET.EMPLOYEES);
    const empMap = {}; employees.forEach(e => empMap[e.employeeId] = e.fullName);
    const stores = readAll_(SHEET.STORES);
    const storeMap = {}; stores.forEach(s => storeMap[s.storeId] = s.storeName);
    const reads = readAll_(SHEET.NOTICE_READS);
    const myReadSet = {};
    reads.forEach(r => { if (String(r.employeeId) === String(employee.employeeId)) myReadSet[r.noticeId] = true; });

    // リアクション集計（1回読みで全件分まとめる）
    const allReactions = readAll_(SHEET.NOTICE_REACTIONS);
    const reactionByNotice = {};
    allReactions.forEach(r => {
      const key = String(r.noticeId);
      (reactionByNotice[key] = reactionByNotice[key] || []).push(r);
    });

    const myStoreIds = getEmployeeStoreIds_(employee);
    const list = notices
      .filter(n => {
        if (n.scope === 'all') return true;
        // 主店舗・兼務店舗のどちらかに一致すれば閲覧可
        return myStoreIds.indexOf(String(n.scope)) >= 0;
      })
      .map(n => ({
        noticeId: n.noticeId,
        title: n.title,
        bodyExcerpt: String(n.body || '').slice(0, 80),
        scope: n.scope,
        scopeLabel: n.scope === 'all' ? '全社' : (storeMap[n.scope] || n.scope),
        postedBy: n.postedBy,
        postedByName: empMap[n.postedBy] || n.postedBy,
        createdAt: toIsoDateTime_(n.createdAt),
        pinned: !!n.pinned,
        read: !!myReadSet[n.noticeId],
        reactions: summarizeReactions_(reactionByNotice[String(n.noticeId)] || [], employee.employeeId, empMap)
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return a.createdAt < b.createdAt ? 1 : -1;
      });
    return ok_({ list });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function getNotice(token, noticeId) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!found) return err_('NOT_FOUND', 'お知らせが見つかりません');
    const n = found.obj;
    if (n.scope !== 'all' && !isStoreAssignedToEmployee_(employee, n.scope)) {
      return err_('FORBIDDEN', '閲覧権限がありません');
    }
    const employees = readAll_(SHEET.EMPLOYEES);
    const empMap = {}; employees.forEach(e => empMap[e.employeeId] = e.fullName);
    const comments = readAll_(SHEET.NOTICE_COMMENTS)
      .filter(c => String(c.noticeId) === String(noticeId))
      .map(c => ({
        commentId: c.commentId,
        authorId: c.authorId,
        authorName: empMap[c.authorId] || c.authorId,
        body: c.body,
        createdAt: toIsoDateTime_(c.createdAt),
        mine: String(c.authorId) === String(employee.employeeId)
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

    const already = readAll_(SHEET.NOTICE_READS).some(r =>
      String(r.noticeId) === String(noticeId) &&
      String(r.employeeId) === String(employee.employeeId));
    if (!already) {
      appendObj_(SHEET.NOTICE_READS, {
        noticeId: noticeId, employeeId: employee.employeeId, readAt: new Date()
      });
    }

    let attachments = [];
    try { attachments = JSON.parse(n.attachmentUrls || '[]') || []; }
    catch (_) { attachments = []; }

    const canManage = String(n.postedBy) === String(employee.employeeId) || can_(employee, 'masterEdit');
    const stores = readAll_(SHEET.STORES);
    const storeMap = {}; stores.forEach(s => storeMap[s.storeId] = s.storeName);
    return ok_({
      noticeId: n.noticeId,
      title: n.title,
      body: n.body,
      scope: n.scope,
      scopeLabel: n.scope === 'all' ? '全社' : (storeMap[n.scope] || n.scope),
      postedBy: n.postedBy,
      postedByName: empMap[n.postedBy] || n.postedBy,
      createdAt: toIsoDateTime_(n.createdAt),
      updatedAt: toIsoDateTime_(n.updatedAt),
      pinned: !!n.pinned,
      attachments: attachments,
      comments: comments,
      reactions: buildReactionsForNotice_(noticeId, employee.employeeId, empMap),
      canEdit: canManage,
      canDelete: canManage
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function createNotice(token, payload) {
  try {
    const employee = requirePerm_(token, 'noticePost');
    if (!payload || !payload.title || !payload.body) return err_('INVALID', 'タイトルと本文は必須です');
    const scope = payload.scope || 'all';
    const scopeErr = validateNoticeScope_(employee, scope);
    if (scopeErr) return err_('FORBIDDEN', scopeErr);
    const pinned = !!payload.pinned;

    const newAtts = Array.isArray(payload.attachments) ? payload.attachments : [];
    const limitErr = validateAttachments_(newAtts, 0);
    if (limitErr) return err_('INVALID', limitErr);

    const urls = uploadAttachments_(newAtts);
    if (urls === null) return err_('CONFIG', 'DRIVE_FOLDER_ID が未設定です');

    const row = {
      noticeId: uuid_(),
      title: payload.title,
      body: payload.body,
      scope: scope,
      postedBy: employee.employeeId,
      attachmentUrls: JSON.stringify(urls),
      pinned: pinned,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    appendObj_(SHEET.NOTICES, row);
    audit_(employee.employeeId, 'NOTICE_CREATE', row.noticeId, scope + (pinned ? ' (pinned)' : ''));
    return ok_({ noticeId: row.noticeId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/**
 * お知らせの scope が「全社」または「投稿者自身の所属店舗」のみ許可されることを検証。
 * masterEdit 権限者は任意の店舗を scope に指定可能（運用上の管理目的）。
 * 問題なければ null、エラーなら文字列を返す。
 */
function validateNoticeScope_(employee, scope) {
  if (scope === 'all') return null;
  if (can_(employee, 'masterEdit')) return null;
  const myStores = getEmployeeStoreIds_(employee);
  if (myStores.length === 0) {
    return '所属店舗が設定されていないため「自店舗のみ」公開はできません';
  }
  if (myStores.indexOf(String(scope)) < 0) {
    return '自分が所属する店舗以外を公開範囲に指定することはできません';
  }
  return null;
}

/** 添付配列の件数・合計サイズを検証。問題なければ null、エラーなら文字列を返す */
function validateAttachments_(newAtts, existingCount) {
  if (newAtts.length + (existingCount || 0) > NOTICE_MAX_ATTACHMENTS) {
    return `添付ファイルは ${NOTICE_MAX_ATTACHMENTS} 件までです`;
  }
  let totalBytes = 0;
  for (let i = 0; i < newAtts.length; i++) {
    const a = newAtts[i];
    if (a && a.dataBase64) {
      totalBytes += Math.floor(a.dataBase64.length * 3 / 4);
    }
  }
  if (totalBytes > NOTICE_MAX_ATTACHMENT_TOTAL_BYTES) {
    const mb = Math.floor(NOTICE_MAX_ATTACHMENT_TOTAL_BYTES / 1024 / 1024);
    return `新規添付ファイルの合計サイズは ${mb}MB までです`;
  }
  return null;
}

/** 添付配列を Drive へアップロードして URL 配列を返す。DRIVE_FOLDER_ID 未設定なら null */
function uploadAttachments_(atts) {
  if (!atts || atts.length === 0) return [];
  const folderId = getProp_(PROP.DRIVE_FOLDER_ID);
  if (!folderId) return null;
  const folder = DriveApp.getFolderById(folderId);
  const urls = [];
  atts.forEach(a => {
    if (!a || !a.dataBase64) return;
    const bytes = Utilities.base64Decode(a.dataBase64);
    const blob = Utilities.newBlob(bytes, a.mimeType || 'application/octet-stream', a.name || 'upload');
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW);
    urls.push({
      fileId: file.getId(),
      name: a.name || file.getName(),
      url: file.getUrl(),
      mimeType: a.mimeType || ''
    });
  });
  return urls;
}

function updateNotice(token, noticeId, payload) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!found) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (String(found.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '編集権限がありません');
    }
    if (!payload || !payload.title || !payload.body) return err_('INVALID', 'タイトルと本文は必須です');
    if (payload.scope) {
      const scopeErr = validateNoticeScope_(employee, payload.scope);
      if (scopeErr) return err_('FORBIDDEN', scopeErr);
    }

    let existingAtts = [];
    try { existingAtts = JSON.parse(found.obj.attachmentUrls || '[]') || []; } catch (_) {}

    // 残す既存添付ファイルを keepFileIds で受け取る。指定が無ければ全て残す。
    const keepIds = Array.isArray(payload.keepFileIds)
      ? payload.keepFileIds.map(String)
      : existingAtts.map(a => String(a.fileId || '')).filter(Boolean);
    const keptAtts = existingAtts.filter(a => a.fileId && keepIds.indexOf(String(a.fileId)) >= 0);
    const removeAtts = existingAtts.filter(a => a.fileId && keepIds.indexOf(String(a.fileId)) < 0);

    // 削除対象ファイルをゴミ箱送り
    removeAtts.forEach(a => {
      try { DriveApp.getFileById(a.fileId).setTrashed(true); }
      catch (e) { console.error('trash file failed', a.fileId, e); }
    });

    const newAtts = Array.isArray(payload.attachments) ? payload.attachments : [];
    const limitErr = validateAttachments_(newAtts, keptAtts.length);
    if (limitErr) return err_('INVALID', limitErr);

    const newUrls = uploadAttachments_(newAtts);
    if (newUrls === null) return err_('CONFIG', 'DRIVE_FOLDER_ID が未設定です');

    const allUrls = keptAtts.concat(newUrls);
    const updated = Object.assign({}, found.obj, {
      title: payload.title,
      body: payload.body,
      scope: payload.scope || found.obj.scope,
      pinned: payload.pinned !== undefined ? !!payload.pinned : !!found.obj.pinned,
      attachmentUrls: JSON.stringify(allUrls),
      updatedAt: new Date()
    });
    updateRow_(SHEET.NOTICES, found.rowIndex, updated);
    audit_(employee.employeeId, 'NOTICE_UPDATE', noticeId,
      `removed=${removeAtts.length} added=${newUrls.length}`);
    return ok_({ noticeId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function setNoticePinned(token, noticeId, pinned) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!found) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (String(found.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '操作権限がありません');
    }
    updateRow_(SHEET.NOTICES, found.rowIndex, Object.assign({}, found.obj, {
      pinned: !!pinned,
      updatedAt: new Date()
    }));
    audit_(employee.employeeId, 'NOTICE_PIN', noticeId, pinned ? 'on' : 'off');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function deleteNotice(token, noticeId) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!found) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (String(found.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '削除権限がありません');
    }

    // 添付ファイルを Drive ゴミ箱送り
    try {
      const atts = JSON.parse(found.obj.attachmentUrls || '[]') || [];
      atts.forEach(a => {
        if (a && a.fileId) {
          try { DriveApp.getFileById(a.fileId).setTrashed(true); }
          catch (e) { console.error('trash file failed', a.fileId, e); }
        }
      });
    } catch (_) {}

    // 関連コメント・既読・リアクションをカスケード削除
    deleteRowsWhere_(SHEET.NOTICE_COMMENTS, o => String(o.noticeId) === String(noticeId));
    deleteRowsWhere_(SHEET.NOTICE_READS, o => String(o.noticeId) === String(noticeId));
    deleteRowsWhere_(SHEET.NOTICE_REACTIONS, o => String(o.noticeId) === String(noticeId));

    // 本体削除
    const sh = getSheet_(SHEET.NOTICES);
    sh.deleteRow(found.rowIndex);

    audit_(employee.employeeId, 'NOTICE_DELETE', noticeId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function addComment(token, noticeId, body) {
  try {
    const employee = requirePerm_(token, 'commentPost');
    if (!body || !String(body).trim()) return err_('INVALID', 'コメント本文は必須です');
    const noticeRow = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!noticeRow) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (noticeRow.obj.scope !== 'all' && !isStoreAssignedToEmployee_(employee, noticeRow.obj.scope)) {
      return err_('FORBIDDEN', '閲覧権限がありません');
    }
    const row = {
      commentId: uuid_(),
      noticeId: noticeId,
      authorId: employee.employeeId,
      body: body,
      createdAt: new Date()
    };
    appendObj_(SHEET.NOTICE_COMMENTS, row);
    audit_(employee.employeeId, 'COMMENT_CREATE', noticeId, '');
    return ok_({ commentId: row.commentId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function deleteComment(token, commentId) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICE_COMMENTS, o => String(o.commentId) === String(commentId));
    if (!found) return err_('NOT_FOUND', 'コメントが見つかりません');
    if (String(found.obj.authorId) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '削除権限がありません');
    }
    const sh = getSheet_(SHEET.NOTICE_COMMENTS);
    sh.deleteRow(found.rowIndex);
    audit_(employee.employeeId, 'COMMENT_DELETE', commentId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function getReadStatus(token, noticeId) {
  try {
    const { employee } = requireAuth_(token);
    const found = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!found) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (String(found.obj.postedBy) !== String(employee.employeeId) && !can_(employee, 'masterEdit')) {
      return err_('FORBIDDEN', '投稿者のみ既読状況を確認できます');
    }
    const scope = found.obj.scope;
    const employees = readAll_(SHEET.EMPLOYEES).filter(e =>
      e.active && (scope === 'all' || String(e.storeId) === String(scope)));
    const reads = readAll_(SHEET.NOTICE_READS).filter(r => String(r.noticeId) === String(noticeId));
    const readSet = {}; reads.forEach(r => readSet[r.employeeId] = r.readAt);
    const stats = employees.map(e => ({
      employeeId: e.employeeId,
      fullName: e.fullName,
      read: !!readSet[e.employeeId],
      readAt: readSet[e.employeeId] ? toIsoDateTime_(readSet[e.employeeId]) : ''
    }));
    return ok_({
      total: stats.length,
      readCount: stats.filter(s => s.read).length,
      stats
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/* ---------------------------------------------------------------------------
 *  8.1 お知らせリアクション（確認スタンプ）
 * --------------------------------------------------------------------------- */

/** 渡された rows（noticeId が一致する Reaction 行）を emoji 別に集計 */
function summarizeReactions_(rows, viewerId, empMap) {
  return NOTICE_REACTION_EMOJIS.map(emoji => {
    const matched = rows
      .filter(r => String(r.emoji) === String(emoji))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    return {
      emoji: emoji,
      count: matched.length,
      mine: matched.some(r => String(r.employeeId) === String(viewerId)),
      users: matched.map(r => ({
        employeeId: r.employeeId,
        fullName: (empMap && empMap[r.employeeId]) || r.employeeId
      }))
    };
  });
}

/** noticeId 単位での集計（呼び出し側で1件ずつ取得したいケース用） */
function buildReactionsForNotice_(noticeId, viewerId, empMap) {
  const rows = readAll_(SHEET.NOTICE_REACTIONS)
    .filter(r => String(r.noticeId) === String(noticeId));
  return summarizeReactions_(rows, viewerId, empMap);
}

/** 公開: お知らせへリアクションをトグル（押下/取消） */
function toggleNoticeReaction(token, noticeId, emoji) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です。しばらくお待ちください');
    const { employee } = requireAuth_(token);
    if (NOTICE_REACTION_EMOJIS.indexOf(emoji) < 0) {
      return err_('INVALID', '無効なリアクションです');
    }
    const notice = findRow_(SHEET.NOTICES, o => String(o.noticeId) === String(noticeId));
    if (!notice) return err_('NOT_FOUND', 'お知らせが見つかりません');
    if (notice.obj.scope !== 'all' && !isStoreAssignedToEmployee_(employee, notice.obj.scope)) {
      return err_('FORBIDDEN', '閲覧権限がありません');
    }

    const existing = findRow_(SHEET.NOTICE_REACTIONS, o =>
      String(o.noticeId) === String(noticeId) &&
      String(o.employeeId) === String(employee.employeeId) &&
      String(o.emoji) === String(emoji));

    let action;
    if (existing) {
      getSheet_(SHEET.NOTICE_REACTIONS).deleteRow(existing.rowIndex);
      action = 'removed';
    } else {
      appendObj_(SHEET.NOTICE_REACTIONS, {
        reactionId: uuid_(),
        noticeId: noticeId,
        employeeId: employee.employeeId,
        emoji: emoji,
        createdAt: new Date()
      });
      action = 'added';
    }
    audit_(employee.employeeId, 'NOTICE_REACT', noticeId, `${action} ${emoji}`);

    const employees = readAll_(SHEET.EMPLOYEES);
    const empMap = {}; employees.forEach(e => empMap[e.employeeId] = e.fullName);
    return ok_({
      reactions: buildReactionsForNotice_(noticeId, employee.employeeId, empMap),
      action: action
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ===========================================================================
 *  9. マスタ（管理者向け）
 * =========================================================================== */

function listEmployees(token) {
  try {
    requirePerm_(token, 'masterEdit');
    ensureColumns_(SHEET.EMPLOYEES);
    const employees = readAll_(SHEET.EMPLOYEES).map(e => ({
      employeeId: e.employeeId,
      fullName: e.fullName,
      birthDate: toIsoDate_(e.birthDate),
      storeId: e.storeId,
      secondaryStoreIds: parseStoreIdsField_(e.secondaryStoreIds),
      positionLabel: e.positionLabel || '',
      jobType: e.jobType,
      email: e.email,
      active: !!e.active,
      hireDate: toIsoDate_(e.hireDate),
      leaveDate: toIsoDate_(e.leaveDate),
      pwResetRequired: !!e.pwResetRequired,
      roleFlagsJson: e.roleFlagsJson
    }));
    return ok_({ list: employees });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function listStores(token) {
  try {
    requireAuth_(token);
    const stores = readAll_(SHEET.STORES);
    return ok_({ list: stores });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function upsertEmployee(token, emp) {
  try {
    const actor = requirePerm_(token, 'masterEdit');
    if (!emp || !emp.employeeId) return err_('INVALID', 'employeeId は必須です');
    const existing = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(emp.employeeId));
    if (existing) {
      const merged = Object.assign({}, existing.obj, emp, { updatedAt: new Date() });
      merged.passwordHash = existing.obj.passwordHash;
      merged.salt = existing.obj.salt;
      updateRow_(SHEET.EMPLOYEES, existing.rowIndex, merged);
      audit_(actor.employeeId, 'EMP_UPDATE', emp.employeeId, '');
      return ok_({ mode: 'update' });
    }
    if (!emp.initialPassword) return err_('INVALID', '新規追加には initialPassword が必要です');
    const salt = generateSalt_();
    const row = {
      employeeId: emp.employeeId,
      passwordHash: hashPassword_(emp.initialPassword, salt),
      salt,
      fullName: emp.fullName || '',
      birthDate: emp.birthDate ? new Date(emp.birthDate) : '',
      storeId: emp.storeId || '',
      jobType: emp.jobType || JOB.STAFF,
      roleFlagsJson: emp.roleFlagsJson || '',
      email: emp.email || '',
      active: emp.active !== false,
      hireDate: emp.hireDate ? new Date(emp.hireDate) : new Date(),
      leaveDate: emp.leaveDate ? new Date(emp.leaveDate) : '',
      pwResetRequired: true,
      updatedAt: new Date()
    };
    appendObj_(SHEET.EMPLOYEES, row);
    audit_(actor.employeeId, 'EMP_CREATE', emp.employeeId, '');
    return ok_({ mode: 'create' });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/* ---------------------------------------------------------------------------
 *  9.1 社員 新規追加 + 初回ログインメール
 * --------------------------------------------------------------------------- */

/** Eから始まる連番で次の社員IDを生成（E001, E002, ...） */
function generateNextEmployeeId_() {
  const employees = readAll_(SHEET.EMPLOYEES);
  let max = 0;
  employees.forEach(e => {
    const m = String(e.employeeId || '').match(/^E(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!isNaN(n) && n > max) max = n;
    }
  });
  return 'E' + String(max + 1).padStart(3, '0');
}

/**
 * 初回ログイン案内メールを送信。失敗時は throw
 * Gmail送信スコープ(承認が重い)を避けるため、軽量な MailApp.sendEmail を使用。
 * MailApp は script.send_mail スコープだけで動き、Workspace 環境なら 1500通/日。
 */
function sendWelcomeEmail_(fullName, email, employeeId, tempPw) {
  const url = ScriptApp.getService().getUrl();
  const subject = '[社内マイポータル] アカウント発行のお知らせ';
  const body =
    `${fullName} 様\n\n` +
    `社内マイポータルのアカウントを発行しました。\n` +
    `下記の情報でログインしてください。\n\n` +
    `■社員ID: ${employeeId}\n` +
    `■初期パスワード: ${tempPw}\n\n` +
    `■ログインURL\n${url}\n\n` +
    `※初回ログイン直後にパスワード変更画面が表示されます。\n` +
    `　新しいパスワード（8文字以上）を設定してください。\n` +
    `※心当たりのないメールの場合は、お手数ですが管理者までお知らせください。\n` +
    `※このメールは自動送信です。返信されてもお答えできません。\n`;
  MailApp.sendEmail(email, subject, body);
}

/**
 * 公開: 管理者による社員新規追加。
 * 役職(positionLabel) から jobType を逆引き、社員IDを自動採番、
 * 初期パスワードをランダム生成して登録メールを送信する。
 *
 * payload:
 *   fullName            必須
 *   email               必須（重複不可）
 *   positionLabel       必須（POSITION_LABELS のいずれか）
 *   primaryStoreId      任意（Stores に存在する storeId）
 *   secondaryStoreIds[] 任意（兼務店舗の storeId 配列）
 *   birthDate / hireDate 任意
 */
function createEmployeeWithEmail(token, payload) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です。しばらくお待ちください');
    const { employee: actor } = requireAuth_(token);
    if (!isAdminJob_(actor)) {
      return err_('FORBIDDEN', '社員の新規追加は管理者のみ操作できます');
    }
    if (!payload) return err_('INVALID', 'payload がありません');
    const fullName = String(payload.fullName || '').trim();
    const email = String(payload.email || '').trim();
    const positionLabel = String(payload.positionLabel || '').trim();
    if (!fullName) return err_('INVALID', '氏名を入力してください');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err_('INVALID', '有効なメールアドレスを入力してください');
    }
    if (!positionLabel || POSITION_LABELS.indexOf(positionLabel) < 0) {
      return err_('INVALID', '役職を選択してください');
    }

    ensureColumns_(SHEET.EMPLOYEES);

    const employees = readAll_(SHEET.EMPLOYEES);
    const emailLower = email.toLowerCase();
    if (employees.some(e => String(e.email || '').toLowerCase() === emailLower)) {
      return err_('CONFLICT', 'このメールアドレスは既に登録されています');
    }

    const stores = readAll_(SHEET.STORES);
    const storeIds = stores.map(s => String(s.storeId));
    const primary = payload.primaryStoreId ? String(payload.primaryStoreId) : '';
    if (primary && storeIds.indexOf(primary) < 0) {
      return err_('INVALID', '指定の主店舗が店舗マスタにありません');
    }
    const secondaryRaw = Array.isArray(payload.secondaryStoreIds) ? payload.secondaryStoreIds : [];
    const secondary = Array.from(new Set(
      secondaryRaw.map(String).filter(s => s && s !== primary)
    ));
    for (let i = 0; i < secondary.length; i++) {
      if (storeIds.indexOf(secondary[i]) < 0) {
        return err_('INVALID', `兼務店舗 ${secondary[i]} が店舗マスタにありません`);
      }
    }

    const jobType = POSITION_TO_JOB[positionLabel] || JOB.STAFF;
    const newId = generateNextEmployeeId_();
    const tempPw = generateTempPassword_();
    const salt = generateSalt_();

    appendObj_(SHEET.EMPLOYEES, {
      employeeId: newId,
      passwordHash: hashPassword_(tempPw, salt),
      salt: salt,
      fullName: fullName,
      birthDate: payload.birthDate ? new Date(payload.birthDate) : '',
      storeId: primary,
      jobType: jobType,
      roleFlagsJson: '',
      email: email,
      active: true,
      hireDate: payload.hireDate ? new Date(payload.hireDate) : new Date(),
      leaveDate: '',
      pwResetRequired: true,
      tempPassword: '',
      updatedAt: new Date(),
      positionLabel: positionLabel,
      secondaryStoreIds: secondary.length ? JSON.stringify(secondary) : ''
    });
    audit_(actor.employeeId, 'EMP_CREATE', newId,
      `${positionLabel}/${jobType} email=${email} stores=${[primary].concat(secondary).join('|')}`);

    let mailOk = true;
    let mailErrMsg = '';
    try {
      sendWelcomeEmail_(fullName, email, newId, tempPw);
    } catch (mailErr) {
      mailOk = false;
      mailErrMsg = String(mailErr);
      console.error('mail send failed', mailErr);
      audit_(actor.employeeId, 'EMP_CREATE_MAIL_FAIL', newId, mailErrMsg);
    }

    return ok_({
      employeeId: newId,
      mailSent: mailOk,
      mailError: mailOk ? '' : mailErrMsg
    });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/**
 * 既存社員の社員マスタ情報（氏名・メール・役職・店舗・在籍状態）を編集する。
 * 社員管理を閲覧できる masterEdit 権限者が利用できる。
 * パスワード関連（passwordHash / salt / pwResetRequired）は変更しない。
 */
function updateEmployeeProfile(token, payload) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です。しばらくお待ちください');
    const actor = requirePerm_(token, 'masterEdit');
    if (!payload || !payload.employeeId) return err_('INVALID', 'employeeId は必須です');

    ensureColumns_(SHEET.EMPLOYEES);

    const targetId = String(payload.employeeId);
    const existing = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === targetId);
    if (!existing) return err_('NOT_FOUND', '対象の社員が見つかりません');

    const fullName = String(payload.fullName || '').trim();
    const email = String(payload.email || '').trim();
    const positionLabel = String(payload.positionLabel || '').trim();
    if (!fullName) return err_('INVALID', '氏名を入力してください');
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err_('INVALID', '有効なメールアドレスを入力してください');
    }
    if (!positionLabel || POSITION_LABELS.indexOf(positionLabel) < 0) {
      return err_('INVALID', '役職を選択してください');
    }

    const jobType = POSITION_TO_JOB[positionLabel] || JOB.STAFF;
    // 自分自身を管理者以外へ降格すると社員管理画面を失うため締め出し防止
    if (targetId === String(actor.employeeId) && jobType !== JOB.ADMIN) {
      return err_('FORBIDDEN', '自分自身の役職を管理者以外に変更することはできません');
    }

    const employees = readAll_(SHEET.EMPLOYEES);
    const emailLower = email.toLowerCase();
    if (employees.some(e => String(e.employeeId) !== targetId
        && String(e.email || '').toLowerCase() === emailLower)) {
      return err_('CONFLICT', 'このメールアドレスは既に他の社員に登録されています');
    }

    const stores = readAll_(SHEET.STORES);
    const storeIds = stores.map(s => String(s.storeId));
    const primary = payload.primaryStoreId ? String(payload.primaryStoreId) : '';
    if (primary && storeIds.indexOf(primary) < 0) {
      return err_('INVALID', '指定の主店舗が店舗マスタにありません');
    }
    const secondaryRaw = Array.isArray(payload.secondaryStoreIds) ? payload.secondaryStoreIds : [];
    const secondary = Array.from(new Set(
      secondaryRaw.map(String).filter(s => s && s !== primary)
    ));
    for (let i = 0; i < secondary.length; i++) {
      if (storeIds.indexOf(secondary[i]) < 0) {
        return err_('INVALID', `兼務店舗 ${secondary[i]} が店舗マスタにありません`);
      }
    }

    const active = (payload.active === undefined) ? !!existing.obj.active : (payload.active !== false);

    const merged = Object.assign({}, existing.obj, {
      fullName: fullName,
      email: email,
      storeId: primary,
      jobType: jobType,
      positionLabel: positionLabel,
      secondaryStoreIds: secondary.length ? JSON.stringify(secondary) : '',
      active: active,
      updatedAt: new Date()
    });
    // パスワード関連は保持（編集ではパスワードを変えない）
    merged.passwordHash = existing.obj.passwordHash;
    merged.salt = existing.obj.salt;

    updateRow_(SHEET.EMPLOYEES, existing.rowIndex, merged);
    audit_(actor.employeeId, 'EMP_UPDATE', targetId,
      `${positionLabel}/${jobType} email=${email} active=${active} stores=${[primary].concat(secondary).join('|')}`);

    return ok_({ employeeId: targetId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/**
 * エディタから手動実行: pwResetRequired=true のアクティブ社員 全員に
 * 新しい初期パスワードを発行し、初回ログイン案内メールを送り直す。
 *
 * 使い方:
 *   1) GASエディタで「関数選択 → resendAllPendingWelcomes」→ 実行
 *   2) actorEmployeeId 省略時は社員マスタから管理者を自動検出
 *
 * 想定用途: seedNewEmployees 実行中にメール送信が失敗して、
 *           社員レコードはあるけれど本人にPWが届いていない場合の救済。
 */
function resendAllPendingWelcomes(actorEmployeeId) {
  if (!actorEmployeeId) {
    const admins = readAll_(SHEET.EMPLOYEES).filter(e =>
      e.jobType === JOB.ADMIN && e.active !== false);
    if (admins.length === 0) {
      throw new Error('社員マスタに管理者が存在しません');
    }
    actorEmployeeId = admins[0].employeeId;
    console.log('actorEmployeeId が未指定のため、自動選択しました: ' + actorEmployeeId);
  }
  const actorFound = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(actorEmployeeId));
  if (!actorFound) throw new Error('actor employeeId が見つかりません: ' + actorEmployeeId);

  const sh = getSheet_(SHEET.EMPLOYEES);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return '社員マスタが空です';
  const headers = values[0];

  const results = [];
  for (let i = 1; i < values.length; i++) {
    const obj = rowToObj_(headers, values[i]);
    if (obj.active === false) continue;
    if (!obj.pwResetRequired) continue;
    if (!obj.email) {
      results.push(`SKIP ${obj.employeeId} ${obj.fullName}: メール未登録`);
      continue;
    }
    const tempPw = generateTempPassword_();
    const salt = generateSalt_();
    updateRow_(SHEET.EMPLOYEES, i + 1, Object.assign({}, obj, {
      passwordHash: hashPassword_(tempPw, salt),
      salt: salt,
      pwResetRequired: true,
      updatedAt: new Date()
    }));
    try {
      sendWelcomeEmail_(obj.fullName, obj.email, obj.employeeId, tempPw);
      audit_(actorFound.obj.employeeId, 'EMP_RESEND_MAIL', obj.employeeId, 'batch');
      results.push(`OK   ${obj.employeeId} ${obj.fullName} <${obj.email}>`);
    } catch (mailErr) {
      audit_(actorFound.obj.employeeId, 'EMP_RESEND_MAIL_FAIL', obj.employeeId, String(mailErr));
      results.push(`FAIL ${obj.employeeId} ${obj.fullName} : ${mailErr}`);
    }
  }

  const msg = results.length === 0
    ? 'pwResetRequired=true の社員はいませんでした'
    : results.join('\n');
  console.log(msg);
  return msg;
}

/** 公開: 管理者が特定の社員に初回ログインメールを再送信する */
function resendWelcomeEmail(token, targetEmployeeId) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です');
    const { employee: actor } = requireAuth_(token);
    if (!isAdminJob_(actor)) {
      return err_('FORBIDDEN', 'パスワード再発行は管理者のみ操作できます');
    }
    const found = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(targetEmployeeId));
    if (!found) return err_('NOT_FOUND', '対象社員が見つかりません');
    if (!found.obj.email) return err_('INVALID', '対象社員にメールアドレスが登録されていません');

    const tempPw = generateTempPassword_();
    const salt = generateSalt_();
    updateRow_(SHEET.EMPLOYEES, found.rowIndex, Object.assign({}, found.obj, {
      passwordHash: hashPassword_(tempPw, salt),
      salt: salt,
      pwResetRequired: true,
      updatedAt: new Date()
    }));

    try {
      sendWelcomeEmail_(found.obj.fullName, found.obj.email, found.obj.employeeId, tempPw);
    } catch (mailErr) {
      console.error('resend mail failed', mailErr);
      audit_(actor.employeeId, 'EMP_RESEND_MAIL_FAIL', targetEmployeeId, String(mailErr));
      return err_('INTERNAL', 'パスワードはリセットしましたが、メール送信に失敗しました');
    }

    audit_(actor.employeeId, 'EMP_RESEND_MAIL', targetEmployeeId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

/* ===========================================================================
 *  10. 提出書類管理
 * =========================================================================== */

/** 役職フィルタ: targetJobTypes (JSON配列) に jobType が含まれるか */
function isDocTargetedTo_(targetJobTypesJson, jobType) {
  if (!targetJobTypesJson) return true; // 空欄は全員対象
  try {
    const arr = JSON.parse(targetJobTypesJson);
    if (!Array.isArray(arr) || arr.length === 0) return true;
    return arr.indexOf(jobType) >= 0;
  } catch (_) {
    return true;
  }
}

function listDocuments(token) {
  try {
    requireAuth_(token);
    const docs = readAll_(SHEET.DOCUMENTS)
      .filter(d => d.active !== false)
      .map(d => {
        let targets = [];
        try { targets = JSON.parse(d.targetJobTypes || '[]') || []; } catch (_) {}
        return {
          documentId: d.documentId,
          name: d.name,
          description: d.description,
          dueDate: toIsoDate_(d.dueDate),
          targetJobTypes: targets,
          active: d.active !== false,
          createdAt: toIsoDateTime_(d.createdAt),
          updatedAt: toIsoDateTime_(d.updatedAt)
        };
      })
      .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
    return ok_({ list: docs });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function createDocument(token, payload) {
  try {
    const actor = requirePerm_(token, 'masterEdit');
    if (!payload || !payload.name) return err_('INVALID', '書類名は必須です');
    const row = {
      documentId: 'D' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyMMddHHmmss'),
      name: payload.name,
      description: payload.description || '',
      dueDate: payload.dueDate ? new Date(payload.dueDate) : '',
      targetJobTypes: JSON.stringify(Array.isArray(payload.targetJobTypes) ? payload.targetJobTypes : []),
      active: payload.active !== false,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    appendObj_(SHEET.DOCUMENTS, row);
    audit_(actor.employeeId, 'DOC_CREATE', row.documentId, payload.name);
    return ok_({ documentId: row.documentId });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function updateDocument(token, documentId, payload) {
  try {
    const actor = requirePerm_(token, 'masterEdit');
    if (!payload || !payload.name) return err_('INVALID', '書類名は必須です');
    const found = findRow_(SHEET.DOCUMENTS, o => String(o.documentId) === String(documentId));
    if (!found) return err_('NOT_FOUND', '書類が見つかりません');
    const updated = Object.assign({}, found.obj, {
      name: payload.name,
      description: payload.description || '',
      dueDate: payload.dueDate ? new Date(payload.dueDate) : '',
      targetJobTypes: JSON.stringify(Array.isArray(payload.targetJobTypes) ? payload.targetJobTypes : []),
      active: payload.active !== false,
      updatedAt: new Date()
    });
    updateRow_(SHEET.DOCUMENTS, found.rowIndex, updated);
    audit_(actor.employeeId, 'DOC_UPDATE', documentId, payload.name);
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function deleteDocument(token, documentId) {
  try {
    const actor = requirePerm_(token, 'masterEdit');
    const found = findRow_(SHEET.DOCUMENTS, o => String(o.documentId) === String(documentId));
    if (!found) return err_('NOT_FOUND', '書類が見つかりません');
    // 関連する提出記録も削除
    deleteRowsWhere_(SHEET.SUBMISSIONS, o => String(o.documentId) === String(documentId));
    const sh = getSheet_(SHEET.DOCUMENTS);
    sh.deleteRow(found.rowIndex);
    audit_(actor.employeeId, 'DOC_DELETE', documentId, '');
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** 自分が提出すべき書類の一覧（一般社員ビュー） */
function listMyDocuments(token) {
  try {
    const { employee } = requireAuth_(token);
    const docs = readAll_(SHEET.DOCUMENTS).filter(d => d.active !== false);
    const submissions = readAll_(SHEET.SUBMISSIONS)
      .filter(s => String(s.employeeId) === String(employee.employeeId));
    const subByDoc = {};
    submissions.forEach(s => { subByDoc[s.documentId] = s; });

    const today = new Date(); today.setHours(0, 0, 0, 0);

    const list = docs
      .filter(d => isDocTargetedTo_(d.targetJobTypes, employee.jobType))
      .map(d => {
        const sub = subByDoc[d.documentId];
        const submitted = !!(sub && sub.status === 'submitted');
        const dueIso = toIsoDate_(d.dueDate);
        const dueDate = d.dueDate ? new Date(d.dueDate) : null;
        const overdue = !submitted && dueDate && dueDate < today;
        return {
          documentId: d.documentId,
          name: d.name,
          description: d.description,
          dueDate: dueIso,
          submitted: submitted,
          submittedAt: sub ? toIsoDateTime_(sub.confirmedAt) : '',
          overdue: overdue
        };
      })
      .sort((a, b) => {
        // 未提出超過 → 未提出 → 提出済み の順、各内で期限昇順
        const aRank = a.submitted ? 2 : (a.overdue ? 0 : 1);
        const bRank = b.submitted ? 2 : (b.overdue ? 0 : 1);
        if (aRank !== bRank) return aRank - bRank;
        return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0;
      });

    return ok_({ list });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** 社員×書類のマトリクス（管理者ビュー） */
function listSubmissionMatrix(token) {
  try {
    requirePerm_(token, 'masterEdit');
    const docs = readAll_(SHEET.DOCUMENTS).filter(d => d.active !== false);
    const employees = readAll_(SHEET.EMPLOYEES).filter(e => e.active !== false);
    const stores = readAll_(SHEET.STORES);
    const storeMap = {}; stores.forEach(s => storeMap[s.storeId] = s.storeName);
    const submissions = readAll_(SHEET.SUBMISSIONS);

    // submission lookup: subMap[employeeId][documentId] = submission
    const subMap = {};
    submissions.forEach(s => {
      if (!subMap[s.employeeId]) subMap[s.employeeId] = {};
      subMap[s.employeeId][s.documentId] = s;
    });

    const today = new Date(); today.setHours(0, 0, 0, 0);

    const docList = docs.map(d => ({
      documentId: d.documentId,
      name: d.name,
      dueDate: toIsoDate_(d.dueDate),
      targetJobTypes: (function() {
        try { return JSON.parse(d.targetJobTypes || '[]') || []; } catch (_) { return []; }
      })()
    }));

    const rows = employees.map(emp => {
      const cells = docList.map(d => {
        const targeted = isDocTargetedTo_(d.targetJobTypes && d.targetJobTypes.length > 0 ? JSON.stringify(d.targetJobTypes) : '', emp.jobType);
        if (!targeted) return { documentId: d.documentId, applicable: false };
        const sub = (subMap[emp.employeeId] || {})[d.documentId];
        const submitted = !!(sub && sub.status === 'submitted');
        const dueDate = d.dueDate ? new Date(d.dueDate) : null;
        const overdue = !submitted && dueDate && dueDate < today;
        return {
          documentId: d.documentId,
          applicable: true,
          submitted: submitted,
          submittedAt: sub ? toIsoDateTime_(sub.confirmedAt) : '',
          confirmedBy: sub ? sub.confirmedBy : '',
          overdue: overdue
        };
      });
      return {
        employeeId: emp.employeeId,
        fullName: emp.fullName,
        jobType: emp.jobType,
        storeName: storeMap[emp.storeId] || ''
      };
    });

    // 行列構造で返す
    const matrix = employees.map((emp, idx) => ({
      employeeId: emp.employeeId,
      fullName: emp.fullName,
      jobType: emp.jobType,
      storeId: emp.storeId || '',
      storeName: storeMap[emp.storeId] || '',
      cells: docList.map(d => {
        const targeted = isDocTargetedTo_(JSON.stringify(d.targetJobTypes || []), emp.jobType);
        if (!targeted) return { documentId: d.documentId, applicable: false };
        const sub = (subMap[emp.employeeId] || {})[d.documentId];
        const submitted = !!(sub && sub.status === 'submitted');
        const dueDate = d.dueDate ? new Date(d.dueDate) : null;
        const overdue = !submitted && dueDate && dueDate < today;
        return {
          documentId: d.documentId,
          applicable: true,
          submitted: submitted,
          submittedAt: sub ? toIsoDateTime_(sub.confirmedAt) : '',
          overdue: overdue
        };
      })
    }));

    return ok_({ documents: docList, employees: matrix });
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

function markSubmitted(token, employeeId, documentId) {
  const lock = LockService.getScriptLock();
  try {
    if (!lock.tryLock(10000)) return err_('BUSY', '処理中です');
    const actor = requirePerm_(token, 'masterEdit');
    const doc = findRow_(SHEET.DOCUMENTS, o => String(o.documentId) === String(documentId));
    if (!doc) return err_('NOT_FOUND', '書類が見つかりません');
    const emp = findRow_(SHEET.EMPLOYEES, o => String(o.employeeId) === String(employeeId));
    if (!emp) return err_('NOT_FOUND', '社員が見つかりません');

    const existing = findRow_(SHEET.SUBMISSIONS, o =>
      String(o.documentId) === String(documentId) && String(o.employeeId) === String(employeeId));
    if (existing) {
      updateRow_(SHEET.SUBMISSIONS, existing.rowIndex, Object.assign({}, existing.obj, {
        status: 'submitted',
        confirmedAt: new Date(),
        confirmedBy: actor.employeeId
      }));
    } else {
      appendObj_(SHEET.SUBMISSIONS, {
        submissionId: uuid_(),
        documentId: documentId,
        employeeId: employeeId,
        status: 'submitted',
        confirmedAt: new Date(),
        confirmedBy: actor.employeeId,
        note: ''
      });
    }
    audit_(actor.employeeId, 'DOC_SUBMIT_MARK', documentId, employeeId);
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function unmarkSubmitted(token, employeeId, documentId) {
  try {
    const actor = requirePerm_(token, 'masterEdit');
    const existing = findRow_(SHEET.SUBMISSIONS, o =>
      String(o.documentId) === String(documentId) && String(o.employeeId) === String(employeeId));
    if (!existing) return ok_(); // 元から未提出なので何もしない
    const sh = getSheet_(SHEET.SUBMISSIONS);
    sh.deleteRow(existing.rowIndex);
    audit_(actor.employeeId, 'DOC_SUBMIT_UNMARK', documentId, employeeId);
    return ok_();
  } catch (e) {
    if (e && e.code) return err_(e.code, e.message);
    console.error(e);
    return err_('INTERNAL', String(e));
  }
}

/** Top画面バッジ用: 自分の未提出件数 */
function countMyPending_(employee) {
  const docs = readAll_(SHEET.DOCUMENTS).filter(d => d.active !== false);
  const submissions = readAll_(SHEET.SUBMISSIONS)
    .filter(s => String(s.employeeId) === String(employee.employeeId) && s.status === 'submitted');
  const submittedIds = {};
  submissions.forEach(s => { submittedIds[s.documentId] = true; });

  return docs.filter(d => {
    if (!isDocTargetedTo_(d.targetJobTypes, employee.jobType)) return false;
    return !submittedIds[d.documentId];
  }).length;
}
