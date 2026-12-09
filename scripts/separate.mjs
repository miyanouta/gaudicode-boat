// ============================================================
// GAUDICODE 競艇サイト 無料/有料データ分離 CLI (2026-12-09)
// ------------------------------------------------------------
// 朝の生成ワークフロー (生成側) の取り込み/同期ステップで使う。
//
//   node scripts/separate.mjs import <displayDir> <destDataDir> <snapshotDir>
//     表示側の data/ と data-enc/ を snapshot へ写し、暗号化された日は
//     復号して全データを destDataDir (生成側 data/) へ置く。
//
//   node scripts/separate.mjs export <srcDataDir> <displayDir> <snapshotDir>
//     生成側の全データを表示側へ同期する。表示側が取り込み時点
//     (snapshot) より進んでいる日は表示側を優先して上書きしない
//     (従来の display-priority ルールを無料版/暗号文の両方に適用)。
//     SEPARATION_FROM 以降は無料版 (data/) と暗号文 (data-enc/) を書き、
//     それ以前は従来どおり平文をコピーする。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { SEPARATION_FROM, stripDay, encryptDay, decryptDay, getPassphrase } from './separate-lib.mjs';

const DATE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;

function listDates(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((f) => (f.match(DATE_RE) || [])[1]).filter(Boolean).sort();
}

function copyIfExists(src, dst) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return true;
}

function sameFile(a, b) {
  if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

function doImport(displayDir, destDataDir, snapshotDir) {
  fs.mkdirSync(destDataDir, { recursive: true });
  const snapData = path.join(snapshotDir, 'data');
  const snapEnc = path.join(snapshotDir, 'data-enc');
  fs.mkdirSync(snapData, { recursive: true });
  fs.mkdirSync(snapEnc, { recursive: true });
  const dates = new Set([...listDates(path.join(displayDir, 'data')), ...listDates(path.join(displayDir, 'data-enc'))]);
  for (const date of dates) {
    copyIfExists(path.join(displayDir, 'data', `${date}.json`), path.join(snapData, `${date}.json`));
    copyIfExists(path.join(displayDir, 'data-enc', `${date}.json`), path.join(snapEnc, `${date}.json`));
    const dest = path.join(destDataDir, `${date}.json`);
    if (date >= SEPARATION_FROM) {
      const ep = path.join(displayDir, 'data-enc', `${date}.json`);
      if (!fs.existsSync(ep)) throw new Error(`data-enc/${date}.json が無いため取り込めません`);
      const day = decryptDay(JSON.parse(fs.readFileSync(ep, 'utf8')), getPassphrase());
      fs.writeFileSync(dest, JSON.stringify(day, null, 2), 'utf8');
      console.log(`import ${date}: 暗号文から全データを復元`);
    } else {
      copyIfExists(path.join(displayDir, 'data', `${date}.json`), dest);
    }
  }
}

function doExport(srcDataDir, displayDir, snapshotDir) {
  const dispData = path.join(displayDir, 'data');
  const dispEnc = path.join(displayDir, 'data-enc');
  const snapData = path.join(snapshotDir, 'data');
  const snapEnc = path.join(snapshotDir, 'data-enc');
  fs.mkdirSync(dispData, { recursive: true });
  for (const date of listDates(srcDataDir)) {
    const src = path.join(srcDataDir, `${date}.json`);
    const dFree = path.join(dispData, `${date}.json`);
    const sFree = path.join(snapData, `${date}.json`);
    const dEnc = path.join(dispEnc, `${date}.json`);
    const sEnc = path.join(snapEnc, `${date}.json`);
    // 表示側が取り込み時点より進んでいれば表示側を優先する
    if (fs.existsSync(dFree) && fs.existsSync(sFree) && !sameFile(dFree, sFree)) {
      console.log(`skip ${date} (display is newer)`);
      continue;
    }
    if (date >= SEPARATION_FROM && fs.existsSync(dEnc) && fs.existsSync(sEnc) && !sameFile(dEnc, sEnc)) {
      console.log(`skip ${date} (display enc is newer)`);
      continue;
    }
    if (date < SEPARATION_FROM) {
      copyIfExists(src, dFree);
      continue;
    }
    const day = JSON.parse(fs.readFileSync(src, 'utf8'));
    if (day.freeSeparated) throw new Error(`${date}: 生成側データが無料版になっています (同期を中止)`);
    fs.mkdirSync(dispEnc, { recursive: true });
    fs.writeFileSync(dFree, JSON.stringify(stripDay(day), null, 2), 'utf8');
    // 内容が変わっていなければ暗号文は書き直さない (無駄な差分防止)
    let encSame = false;
    if (fs.existsSync(dEnc)) {
      try {
        const prev = decryptDay(JSON.parse(fs.readFileSync(dEnc, 'utf8')), getPassphrase());
        encSame = JSON.stringify(prev) === JSON.stringify(day);
      } catch (_) { encSame = false; }
    }
    if (!encSame) fs.writeFileSync(dEnc, JSON.stringify(encryptDay(day, getPassphrase())), 'utf8');
    console.log(`export ${date}: 無料版と暗号文を書き出し${encSame ? ' (暗号文は変更なし)' : ''}`);
  }
}

const [mode, a, b, c] = process.argv.slice(2);
if (mode === 'import') doImport(a, b, c);
else if (mode === 'export') doExport(a, b, c);
else { console.error('usage: separate.mjs import|export ...'); process.exit(1); }
