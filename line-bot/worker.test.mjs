import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, 'worker.js'), 'utf8');

// worker.js 是 ESM 但副檔名為 .js，複製成 .mjs 再載入
const tmp = mkdtempSync(join(tmpdir(), 'fmc-worker-'));
const file = join(tmp, 'worker.mjs');
writeFileSync(file, src);
const worker = (await import(pathToFileURL(file).href)).default;

// 取出未匯出的純函式（extractMonth / MENU_SKIP_TEXTS）
function pick(name) {
  const m = src.match(new RegExp(`(?:function ${name}\\b[\\s\\S]*?\\n\\}|const ${name} = \\[[\\s\\S]*?\\];)`));
  assert.ok(m, `找不到 ${name}`);
  return new Function(`${m[0]}; return ${name};`)();
}
const extractMonth = pick('extractMonth');
const MENU_SKIP_TEXTS = pick('MENU_SKIP_TEXTS');

const env = { LINE_CHANNEL_SECRET: 's', ADMIN_KEY: 'k', CHAT_HISTORY: { get: async () => null, put: async () => {}, delete: async () => {} } };
const ctx = { waitUntil() {} };

test('GET 回 200（LINE webhook 驗證）', async () => {
  const res = await worker.fetch(new Request('https://x/'), env, ctx);
  assert.equal(res.status, 200);
});

test('POST 沒有簽名 → 403', async () => {
  const res = await worker.fetch(new Request('https://x/', { method: 'POST', body: '{}' }), env, ctx);
  assert.equal(res.status, 403);
});

test('POST 簽名錯誤 → 403', async () => {
  const res = await worker.fetch(new Request('https://x/', { method: 'POST', body: '{}', headers: { 'X-Line-Signature': 'bad' } }), env, ctx);
  assert.equal(res.status, 403);
});

test('/admin 金鑰錯誤 → 403', async () => {
  const res = await worker.fetch(new Request('https://x/admin?key=wrong&userId=U1&mode=on'), env, ctx);
  assert.equal(res.status, 403);
});

test('/admin 缺參數 → 400', async () => {
  const res = await worker.fetch(new Request('https://x/admin?key=k'), env, ctx);
  assert.equal(res.status, 400);
});

test('不支援的 method → 405', async () => {
  const res = await worker.fetch(new Request('https://x/', { method: 'DELETE' }), env, ctx);
  assert.equal(res.status, 405);
});

test('extractMonth 解析 YYYY-MM', () => {
  assert.equal(extractMonth('2026-3 報表'), '2026-03');
});

test('extractMonth 解析中文月份', () => {
  const y = new Date().getFullYear();
  assert.equal(extractMonth('一月報表'), `${y}-01`);
  assert.equal(extractMonth('十二月報表'), `${y}-12`);
});

test('extractMonth 預設為當月', () => {
  const n = new Date();
  assert.equal(extractMonth('報表'), `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`);
});

test('MENU_SKIP_TEXTS 包含 6 個自動回覆關鍵字', () => {
  for (const k of ['預約系統', '前台簽到', '後台簽到', '學習資源', '後台系統', '前台系統']) {
    assert.ok(MENU_SKIP_TEXTS.includes(k), `缺少 ${k}`);
  }
});

test('群組訊息過濾邏輯仍存在', () => {
  assert.match(src, /source\.type === 'group' \|\| event\.source\.type === 'room'/);
});

test('記帳只限管理員 userId', () => {
  assert.match(src, /env\.ADMIN_LINE_USER_ID && userId === env\.ADMIN_LINE_USER_ID/);
});
