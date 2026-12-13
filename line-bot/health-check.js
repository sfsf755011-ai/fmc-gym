/**
 * FMC 健康檢查 Worker
 * Cloudflare Scheduled Trigger — 每小時自動檢查所有系統
 *
 * 部署：npx wrangler deploy health-check.js --name fmc-health-check
 * 環境變數（Cloudflare Dashboard）：
 *   LINE_CHANNEL_ACCESS_TOKEN - 傳送通知用（同主 bot）
 *   ADMIN_LINE_USER_ID        - 通知目標（老闆的 LINE userId）
 */

const CHECKS = [
  {
    name: 'LINE Bot (Cloudflare Worker)',
    url: 'https://fmc-line-bot.sfsf755011.workers.dev',
    method: 'GET',
    expectStatus: 200,
    binding: 'BOT', // 同帳號 Worker 不能走 workers.dev 互打，改用 Service Binding
  },
  {
    name: 'Firebase 資料庫',
    url: 'https://fmc-gym-default-rtdb.asia-southeast1.firebasedatabase.app/data/coaches.json?shallow=true',
    method: 'GET',
    expectStatus: 401, // 資料庫已鎖定，未登入應被拒絕
  },
  {
    name: '前台簽到 (GitHub Pages)',
    url: 'https://sfsf755011-ai.github.io/fmc-gym/',
    method: 'GET',
    expectStatus: 200,
  },
  {
    name: '後台管理 (gym_admin)',
    url: 'https://sfsf755011-ai.github.io/fmc-gym/gym_admin.html',
    method: 'GET',
    expectStatus: 200,
  },
  {
    name: '預約系統 (booking)',
    url: 'https://sfsf755011-ai.github.io/fmc-gym/booking.html',
    method: 'GET',
    expectStatus: 200,
  },
];

async function checkEndpoint(check, env) {
  const start = Date.now();
  try {
    const init = { method: check.method, signal: AbortSignal.timeout(10000) };
    const res = check.binding && env[check.binding]
      ? await env[check.binding].fetch(new Request(check.url, init))
      : await fetch(check.url, init);
    const ms = Date.now() - start;
    if (res.status !== check.expectStatus) {
      return { ok: false, name: check.name, error: `HTTP ${res.status}（預期 ${check.expectStatus}）`, ms };
    }
    return { ok: true, name: check.name, ms };
  } catch (e) {
    return { ok: false, name: check.name, error: e.message || '連線失敗', ms: Date.now() - start };
  }
}

async function sendLineNotification(message, token, userId) {
  await fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify({
      to: userId,
      messages: [{ type: 'text', text: message }],
    }),
  });
}

async function runHealthCheck(env) {
  const results = await Promise.all(CHECKS.map(c => checkEndpoint(c, env)));
  const failed = results.filter(r => !r.ok);
  const now = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' });

  if (failed.length === 0) {
    console.log(`[${now}] 健康檢查通過，所有系統正常`);
    return; // 全部正常時不傳通知，避免打擾
  }

  // 有異常才傳 LINE 通知
  const lines = [
    `🚨 FMC 系統異常通知`,
    `時間：${now}`,
    '',
    '以下系統無法存取：',
    ...failed.map(r => `❌ ${r.name}\n   原因：${r.error}`),
    '',
    '正常：' + results.filter(r => r.ok).map(r => r.name).join('、'),
  ];

  const message = lines.join('\n');
  console.error(message);

  if (env.LINE_CHANNEL_ACCESS_TOKEN && env.ADMIN_LINE_USER_ID) {
    await sendLineNotification(message, env.LINE_CHANNEL_ACCESS_TOKEN, env.ADMIN_LINE_USER_ID);
  }
}

export default {
  // 手動觸發用（GET /health-check）
  async fetch(request, env) {
    if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });

    const results = await Promise.all(CHECKS.map(c => checkEndpoint(c, env)));
    const failed = results.filter(r => !r.ok);
    const summary = results.map(r =>
      `${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? ` (${r.ms}ms)` : ` — ${r.error}`}`
    ).join('\n');

    return new Response(summary, {
      status: failed.length > 0 ? 503 : 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  },

  // Cloudflare Cron Trigger（每小時）
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runHealthCheck(env));
  },
};
