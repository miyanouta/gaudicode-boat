// ============================================================
// GAUDICODE 競艇サイト 無料/有料データ分離ライブラリ (2026-12-09)
// ------------------------------------------------------------
// 脆弱性調査で判明した「無料ページのロックが表示側のみで、公開JSONに
// 全レースの予想が入っている」問題への対策。
//
// SEPARATION_FROM 以降の日付について、表示側リポジトリには
//   - data/<date>.json     : 無料版 (ロック対象レースの予想を除去)
//   - data-enc/<date>.json : 全データの AES-256-GCM 暗号文
// だけを置く。購入者ページは合言葉 (BOOTH購入者ファイルに記載) で
// ブラウザ内復号する。合言葉は GitHub Actions Secret
// BOAT_BUYER_PASSPHRASE としてのみ保持し、コードや公開リポジトリには
// 決して書かない。
//
// SEPARATION_FROM より前の日付は従来どおり平文のまま (公開済みデータは
// 変更しないという運用ルール)。
//
// 保存モード:
//   - 表示側ワークフローは BOAT_SEPARATE_SAVE=1 を設定し、分離保存する
//   - 生成側 (非公開リポジトリ) は未設定のまま全データを平文保存する
//     (生成側 data/ がマスター。表示側への同期時に分離する)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const SEPARATION_FROM = '2026-12-10';
const FREE_RACE_COUNT = 3;
const PBKDF2_ITER = 210000;

// 無料ページ (index.html) の freeRaceSet と同一ロジック:
// 時間帯カテゴリごとに発走順の最初の3レースが無料、それ以外がロック。
export function freeRaceKeySet(day) {
  if (!day || !day.date || day.date < '2026-11-17') return null;
  const byCat = {};
  (day.venues || []).forEach((v, vi) => {
    const cat = v.category || 'デイ';
    (v.races || []).forEach((r, ri) => {
      if (r.status === 'ready') (byCat[cat] = byCat[cat] || []).push({ vi, ri, t: r.startTime || '99:99' });
    });
  });
  const out = new Set();
  Object.values(byCat).forEach((list) => {
    list.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : (a.vi - b.vi) || (a.ri - b.ri)));
    list.slice(0, FREE_RACE_COUNT).forEach((x) => out.add(x.vi + '-' + x.ri));
  });
  return out;
}

// 無料版データ: ロック対象レースから予想そのものを除去する。
// 結果・的中判定・オッズ・展示などの公開情報は残す (無料ページの
// 結果カードと的中率テロップは従来どおり表示される)。
export function stripDay(day) {
  const free = freeRaceKeySet(day);
  const out = JSON.parse(JSON.stringify(day));
  if (!free) return out;
  (out.venues || []).forEach((v, vi) => {
    (v.races || []).forEach((r, ri) => {
      if (free.has(vi + '-' + ri)) return;
      delete r.prediction;
      delete r.morningMarks;
      (r.racers || []).forEach((x) => {
        delete x.score;
        delete x.scoreT;
        delete x.mark;
      });
    });
  });
  out.freeSeparated = true;
  return out;
}

function deriveKey(passphrase, salt) {
  return crypto.pbkdf2Sync(passphrase, salt, PBKDF2_ITER, 32, 'sha256');
}

export function encryptDay(day, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(day), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iter: PBKDF2_ITER,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    ct: Buffer.concat([ct, tag]).toString('base64'),
  };
}

export function decryptDay(env, passphrase) {
  if (!env || env.v !== 1) throw new Error('暗号化データの形式が不正です');
  const salt = Buffer.from(env.salt, 'base64');
  const iv = Buffer.from(env.iv, 'base64');
  const raw = Buffer.from(env.ct, 'base64');
  const ct = raw.subarray(0, raw.length - 16);
  const tag = raw.subarray(raw.length - 16);
  const key = crypto.pbkdf2Sync(passphrase, salt, env.iter || PBKDF2_ITER, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

export function getPassphrase() {
  const p = process.env.BOAT_BUYER_PASSPHRASE;
  if (!p) throw new Error('BOAT_BUYER_PASSPHRASE が未設定のため分離処理を中止します');
  return p;
}

function dataPath(root, dateStr) { return path.join(root, 'data', `${dateStr}.json`); }
function encPath(root, dateStr) { return path.join(root, 'data-enc', `${dateStr}.json`); }

export function dayFileExists(root, dateStr) {
  return fs.existsSync(dataPath(root, dateStr)) || fs.existsSync(encPath(root, dateStr));
}

// 全データを読み込む。暗号化ファイルがあれば復号する。
// 無料版 (freeSeparated) しか無いのに暗号化ファイルが欠けている場合は、
// 予想を失ったまま上書きしないようエラーで止める。
export function loadDayFull(root, dateStr) {
  const ep = encPath(root, dateStr);
  if (dateStr >= SEPARATION_FROM && fs.existsSync(ep)) {
    return decryptDay(JSON.parse(fs.readFileSync(ep, 'utf8')), getPassphrase());
  }
  const dp = dataPath(root, dateStr);
  const day = JSON.parse(fs.readFileSync(dp, 'utf8'));
  if (day.freeSeparated) {
    throw new Error(`data-enc/${dateStr}.json が無いため全データを復元できません (無料版での上書きを防ぐため中止)`);
  }
  return day;
}

function writeAtomic(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

// 保存。分離対象日かつ BOAT_SEPARATE_SAVE=1 のときだけ無料版+暗号文を
// 書き、それ以外は従来どおり全データを平文で書く (生成側マスター用)。
export function saveDaySeparated(day, root, indent = 2) {
  const dateStr = day.date;
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  if (dateStr < SEPARATION_FROM || process.env.BOAT_SEPARATE_SAVE !== '1') {
    writeAtomic(dataPath(root, dateStr), JSON.stringify(day, null, indent));
    return;
  }
  const pass = getPassphrase();
  fs.mkdirSync(path.join(root, 'data-enc'), { recursive: true });
  writeAtomic(dataPath(root, dateStr), JSON.stringify(stripDay(day), null, indent));
  // 内容が変わっていなければ暗号文は書き直さない (salt/iv が毎回変わり
  // 無駄な差分コミットになるため)。
  const ep = encPath(root, dateStr);
  if (fs.existsSync(ep)) {
    try {
      const prev = decryptDay(JSON.parse(fs.readFileSync(ep, 'utf8')), pass);
      if (JSON.stringify(prev) === JSON.stringify(day)) return;
    } catch (_) { /* 壊れていたら書き直す */ }
  }
  writeAtomic(ep, JSON.stringify(encryptDay(day, pass)));
}
