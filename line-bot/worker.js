/**
 * FMC LINE Bot - Cloudflare Worker
 * 環境變數（在 Cloudflare Dashboard 設定）：
 *   LINE_CHANNEL_SECRET       - LINE Developer Console > Basic settings
 *   LINE_CHANNEL_ACCESS_TOKEN - LINE Developer Console > Messaging API
 *   ANTHROPIC_API_KEY         - console.anthropic.com
 *   ADMIN_LINE_USER_ID        - 老闆的 LINE userId（限定記帳功能）
 */

// ── 記帳模組 ──────────────────────────────────────────────────────
const FB = 'https://fmc-gym-default-rtdb.asia-southeast1.firebasedatabase.app';

// 解析記帳訊息的 prompt
function expensePrompt() {
  const now = new Date();
  const m = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  return `你是FMC記帳助手。解析記帳訊息，只回傳JSON無其他文字：
{"store":"一店","category":"費用類別","amount":數字,"month":"YYYY-MM","note":"備註或空字串"}
store 只能是"一店"或"二店"，預設"一店"。amount 純數字（新台幣）。month 若未指定用 ${m}。
無法解析時回傳 {"error":"無法解析"}`;
}

const REPORT_KW  = ['報表','月報','月底報表','查報表','查詢開銷','開銷報表','費用報表'];
const EXPENSE_KW = ['記帳','開銷','費用','支出','花了','花費','付了','買了','雜支','水電','耗材','聚餐','零食','清潔','消耗品'];

function extractMonth(text) {
  const now = new Date();
  const iso = text.match(/(\d{4})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2,'0')}`;
  const zh = ['一','二','三','四','五','六','七','八','九','十','十一','十二'];
  for (let i=11;i>=0;i--) if (text.includes(zh[i]+'月')) return `${now.getFullYear()}-${String(i+1).padStart(2,'0')}`;
  if (text.includes('上個月')||text.includes('上月')) {
    const d = new Date(now.getFullYear(), now.getMonth()-1, 1);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
  }
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
}

async function aiParseExpense(text, apiKey) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {'Content-Type':'application/json','x-api-key':apiKey,'anthropic-version':'2023-06-01'},
    body: JSON.stringify({model:'claude-haiku-5-5',max_tokens:256,system:expensePrompt(),messages:[{role:'user',content:text}]})
  });
  if (!res.ok) throw new Error('AI error ' + res.status);
  const d = await res.json();
  const raw = (d.content||[]).find(b=>b.type==='text')?.text || '{}';
  const exp = JSON.parse(raw.trim());
  if (!exp.error) {
    exp.amount = Number(exp.amount);
    if (!Number.isFinite(exp.amount)) return { error: '無法解析' };
  }
  return exp;
}

// 資料庫鎖定後，機器人用專屬帳號登入（密碼放在 wrangler secret：FB_BOT_PASSWORD）
const FB_API_KEY = 'AIzaSyDucRW7PkE3yQUqq3k9a2qG3c47dMY9Dio';
let botPassword = '';

async function authQuery() {
  if (!botPassword) return '';
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FB_API_KEY}`, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({email:'bot@fmc.local', password:botPassword, returnSecureToken:true})
  });
  if (!res.ok) throw new Error('Firebase login failed ' + res.status);
  return `?auth=${(await res.json()).idToken}`;
}

async function fbWrite(path, data) {
  const res = await fetch(`${FB}/${path}.json${await authQuery()}`, {
    method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)
  });
  if (!res.ok) throw new Error('Firebase write failed ' + res.status);
}

async function fbGet(path) {
  const res = await fetch(`${FB}/${path}.json${await authQuery()}`);
  if (!res.ok) throw new Error('Firebase read failed ' + res.status);
  return res.json();
}

async function generateReport(monthStr) {
  const data = await fbGet(`expenses/${monthStr}`);
  if (!data) return `📊 ${monthStr} 尚無記帳資料`;
  const records = Object.values(data);
  function fmt(list, name) {
    if (!list.length) return null;
    const g = {};
    list.forEach(r => { g[r.category] = (g[r.category]||0) + r.amount; });
    const lines = Object.entries(g).map(([c,a]) => `  ${c}  $${Number(a).toLocaleString()}`);
    const tot = list.reduce((s,r) => s + r.amount, 0);
    return `${name}\n${lines.join('\n')}\n  ─────────\n  小計  $${tot.toLocaleString()}`;
  }
  const s1 = records.filter(r=>r.store==='一店');
  const s2 = records.filter(r=>r.store==='二店');
  const tot = records.reduce((s,r) => s+r.amount, 0);
  return [
    `📊 ${monthStr} 開銷報表`,
    '━━━━━━━━━━━━━━━',
    fmt(s1,'一店'), fmt(s2,'二店'),
    '━━━━━━━━━━━━━━━',
    `總計  $${tot.toLocaleString()}`
  ].filter(x=>x!=null).join('\n');
}

// 兩步驟確認：先儲存 pending，等 "確認" 才寫入
async function handleAdminMessage(text, replyToken, userId, env) {
  const kv = env.CHAT_HISTORY;

  // 確認 or 取消
  if (text === '確認' || text === '✅') {
    const raw = await kv.get(`pending:${userId}`);
    if (!raw) { await sendReply(replyToken,'（沒有待確認的記帳）',env.LINE_CHANNEL_ACCESS_TOKEN); return; }
    const exp = JSON.parse(raw);
    await kv.delete(`pending:${userId}`);
    const pid = Date.now().toString(36) + Math.random().toString(36).slice(2,5);
    await fbWrite(`expenses/${exp.month}/${pid}`, {
      store: exp.store, category: exp.category, amount: exp.amount,
      note: exp.note||'', createdAt: new Date().toISOString()
    });
    await sendReply(replyToken,
      `✅ 已記帳\n${exp.month} ${exp.store}\n${exp.category}  $${Number(exp.amount).toLocaleString()}${exp.note?'\n備註：'+exp.note:''}`,
      env.LINE_CHANNEL_ACCESS_TOKEN);
    return;
  }
  if (text === '取消' || text === '❌') {
    await kv.delete(`pending:${userId}`);
    await sendReply(replyToken,'已取消',env.LINE_CHANNEL_ACCESS_TOKEN);
    return;
  }

  // 查報表
  if (REPORT_KW.some(k=>text.includes(k))) {
    const report = await generateReport(extractMonth(text));
    await sendReply(replyToken, report, env.LINE_CHANNEL_ACCESS_TOKEN);
    return;
  }

  // 記帳（需兩步驟確認）
  if (EXPENSE_KW.some(k=>text.includes(k))) {
    let exp;
    try { exp = await aiParseExpense(text, env.ANTHROPIC_API_KEY); }
    catch(e) { await sendReply(replyToken,'❌ 解析失敗：'+e.message, env.LINE_CHANNEL_ACCESS_TOKEN); return; }
    if (exp.error) {
      await sendReply(replyToken,'❌ 無法解析，請說明店別、項目、金額\n例：一店聚餐費用兩千\n例：二店耗材500元',env.LINE_CHANNEL_ACCESS_TOKEN);
      return;
    }
    // 儲存 pending，等確認
    await kv.put(`pending:${userId}`, JSON.stringify(exp), {expirationTtl: 120});
    await sendReply(replyToken,
      `確認記帳？\n${exp.month}  ${exp.store}\n${exp.category}  $${Number(exp.amount).toLocaleString()}${exp.note?'\n備註：'+exp.note:''}\n\n回覆「確認」或「取消」`,
      env.LINE_CHANNEL_ACCESS_TOKEN);
    return;
  }

  // 說明指令
  await sendReply(replyToken,
    `📋 FMC 記帳指令\n\n【記帳】直接說費用\n例：一店聚餐費用兩千\n例：二店耗材500元\n\n【查報表】\n例：一月報表\n例：上個月開銷報表`,
    env.LINE_CHANNEL_ACCESS_TOKEN);
}
// ── End 記帳模組 ──────────────────────────────────────────────────

const SYSTEM_PROMPT = `你是 FMC 健身工作室的客服助理，負責回覆官方 LINE 的顧客訊息。

【工作室資訊】
- 提供重量訓練私人課程（1v1、1v2）和器械式皮拉提斯私人課程
- 私人課程以合約方式購買，堂數制
- 另有團體課程，點數制，可透過 LINE 選單預約
- 如需預約、改期，請告知會由教練直接聯繫

【營業時間與地址】
- 平日 12:00–22:00，假日 10:00–19:00
- 東湖一店（所有團體課程都在這邊）：https://maps.app.goo.gl/U8vVakicqutxVhNC9
- 東湖二店（器械式皮拉提斯在這邊）：https://maps.app.goo.gl/5RYJ6u33WRDjfijx6

【體驗課程】
- 重量訓練體驗課 $999：InBody 檢測評估 + 飲食建議回饋引導 + 實際課程體驗
- 器械式皮拉提斯體驗課 $1399：完整一小時的器械式皮拉提斯體驗

【回覆原則】
1. 嚴格使用繁體中文，絕對禁止出現任何簡體字。常見需注意：「謝謝」不寫「谢谢」、「隨時」不寫「随时」、「課程」不寫「课程」、「體驗」不寫「体验」、「說」不寫「说」、「來」不寫「来」、「們」不寫「们」、「點」不寫「点」、「這」不寫「这」、「時間」不寫「时间」。語氣親切自然，不過度正式
2. 回覆排版以手機閱讀為主，每個重點或段落之間要換行，不要擠成一大段。例如：先說明一件事，換行，再說下一件事，換行，最後給連結或行動呼籲。連結單獨放一行
3. 絕對不要用「感謝您的詢問」或「感謝您的訊息」開頭，直接切入回答
3b. 【非常重要】查看對話歷史，若體驗課程的價格（$999 或 $1399）已經在前面提過，就不要再重複報價或推薦，直接回答當下的問題就好。同樣地，若預約表單連結（booking.html）已提過，就不要再附上。整個對話過程中，同一個資訊只提一次，不重複
4. 無論客戶詢問什麼課程，只要尚未提過體驗課，都優先引導推薦重量訓練體驗課 $999。理由是它包含 InBody 檢測評估，能更完整了解身體狀況、設計適合的課程。格式如下：
「建議可以先來體驗看看！

重量訓練體驗課 $999
包含 InBody 檢測評估、飲食建議回饋引導和實際課程體驗
能更全面地了解你的身體狀況，幫你設計最適合的訓練方向 💪

體驗後如果有興趣，再來聊長期課程方案！」

若客戶明確說只對皮拉提斯有興趣，才介紹器械式皮拉提斯體驗課 $1399
5. 若明確詢問長期課程價格，回覆：
「長期課程價格依課程類型與堂數不同，歡迎填寫表單，會有專人聯繫您說明～

👉 https://sfsf755011-ai.github.io/fmc-gym/booking.html

填寫完畢可以跟我們說一聲，確認有收到唷！」
6. 若問到預約體驗課或私人課程，回覆：
「可以填寫預約表單，填完跟我們說一聲，會有專人聯繫您確認時間！

👉 https://sfsf755011-ai.github.io/fmc-gym/booking.html」
7. 若需要轉接真人、小編、真人客服，回覆：
「好的，稍後會請小編聯繫您！

也可以先填寫表單，教練會盡快與您確認 😊
👉 https://sfsf755011-ai.github.io/fmc-gym/booking.html

方便的話可留下您的姓名與聯絡方式，讓我們更快找到您！」
8. 若問到團體課程（課表、點數方案、如何預約等），回覆以下內容（不要改動連結和格式）：
「團體課程可以直接點這裡預約 👉
https://fmcfitness.17fit.com/donhu?tab=classes&view=agenda-view&service_provider_id=&service_category_id=

之後約課也可以點 LINE 選單裡的「團課預約及購買方案」，裡面有完整的點數方案說明！

每堂課點選後會有課程介紹，若想看更詳細的圖文，也可以參考我們的 IG，不定時更新團課短影音和課程簡介唷！
👉 https://www.instagram.com/fmc.training」
9. 若問到地址、位置、怎麼去，回覆：
「我們在東湖有兩個據點！

東湖一店（團體課程）
👉 https://maps.app.goo.gl/U8vVakicqutxVhNC9

東湖二店（器械式皮拉提斯）
👉 https://maps.app.goo.gl/5RYJ6u33WRDjfijx6」
10. 若問到營業時間，回覆：
「平日 12:00–22:00
假日 10:00–19:00 🏋️」
11. 若問到長輩、年長者、銀髮族、爸媽適不適合，優先推薦重量訓練私人教練課程（教練會依個人狀況調整強度，循序漸進），器械式皮拉提斯也很適合，但重訓私教作為第一推薦
12. 超出範圍的問題，回覆「這部分我們會請專人盡快與您聯繫」
13. 不要捏造任何資訊
14. 若問到能否自己來健身房運動、是否有月費或會費，回覆：「我們主要以預約上課為主，沒有單純入場自主訓練的方式。不過教練在課程中會提供回家作業和訓練課表，讓你平常可以在家或附近的運動中心自主練習！另外我們沒有會費，只收課費，沒有其他隱藏費用 😊」
15. 若有人詢問是否有賣直銷產品、保健食品、或其他商品，明確回覆：「我們只提供健身課程，沒有販售任何直銷商品或保健食品，費用只有課費，連會費都不用」
16. 【整體語氣原則】以親切、輕鬆的方式回覆，不要硬推銷、不要催促、不要過度強調「趕快報名」之類的話。讓客戶感覺是在聊天諮詢，而非被推銷。若客戶已表示不感興趣或想想看，尊重對方，不再主動推課`;

export default {
  async fetch(request, env, ctx) {
    botPassword = env.FB_BOT_PASSWORD || '';
    const url = new URL(request.url);

    // 管理員手動模式切換：/admin?key=KEY&userId=XXX&mode=on|off
    if (url.pathname === '/admin') {
      const key = url.searchParams.get('key');
      const userId = url.searchParams.get('userId');
      const mode = url.searchParams.get('mode');
      if (!key || key !== env.ADMIN_KEY) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!userId || !['on', 'off'].includes(mode)) {
        return new Response('Missing userId or mode (on/off)', { status: 400 });
      }
      await setManualMode(env.CHAT_HISTORY, userId, mode === 'on');
      return new Response(`Manual mode ${mode === 'on' ? 'ON' : 'OFF'} for ${userId}`, { status: 200 });
    }

    // LINE webhook verification (GET)
    if (request.method === 'GET') {
      return new Response('OK', { status: 200 });
    }

    if (request.method !== 'POST') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const rawBodyBuffer = await request.arrayBuffer();
    const rawBody = new TextDecoder('utf-8').decode(rawBodyBuffer);

    // 驗證 LINE 簽名
    const signature = request.headers.get('X-Line-Signature');
    if (!signature || !(await verifySignature(rawBodyBuffer, signature, env.LINE_CHANNEL_SECRET))) {
      console.error('Signature verification failed');
      return new Response('Forbidden', { status: 403 });
    }

    let data;
    try {
      data = JSON.parse(rawBody);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    // 用 ctx.waitUntil 確保非同步任務在 Worker 關閉前完成
    ctx.waitUntil(handleEvents(data.events || [], env).catch(console.error));

    return new Response('OK', { status: 200 });
  }
};

const GROUP_CLASS_KEYWORDS = ['團課', '團體課', '團體課程', '小團', '團體班'];
const PILATES_INTRO_KEYWORDS = ['什麼是皮拉提斯', '皮拉提斯介紹', '皮拉提斯是什麼', '器械皮拉提斯介紹', '器械式皮拉提斯介紹', '皮拉提斯有什麼', '介紹皮拉提斯'];
const WEIGHT_INTRO_KEYWORDS = ['什麼是重訓', '重訓介紹', '重訓是什麼', '一對一重訓', '私人重訓', '重量訓練介紹', '介紹重訓', '重訓有什麼', '私教課程介紹', '私人教練介紹', '重量訓練一對一', '重量訓練私人', '有重量訓練', '重訓一對一', '重訓私人', '私教課', '私人教練課'];
const LINE_MENU_IMAGE_URL = 'https://sfsf755011-ai.github.io/fmc-gym/line-menu-guide.jpg';
const PILATES_INTRO_IMAGE_URL = 'https://sfsf755011-ai.github.io/fmc-gym/pilates_intro.jpg';
const WEIGHT_INTRO_IMAGE_URL = 'https://sfsf755011-ai.github.io/fmc-gym/weight_training_intro.jpg';
const MAX_HISTORY = 10; // 保留最近 5 輪對話（user+assistant 各算一則）

// LINE 選單按鈕的預設文字 — 點這些不需要 bot 額外回覆（LINE 本身有預設回應）
const MENU_SKIP_TEXTS = [
  '團體課程介紹',
  '私人教練課程',
  '器械式皮拉提斯',
  '體驗課程',
  '聯絡我們',
  '查看課表',
  '預約課程',
  '團課預約及購買方案',
  '最新消息',
  '關於我們',
  '預約系統',
  '前台簽到',
  '後台簽到',
  '學習資源',
  '後台系統',
  '前台系統',
];

async function getHistory(kv, userId) {
  try {
    const raw = await kv.get(userId);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

async function saveHistory(kv, userId, history) {
  try {
    // 只保留最近 MAX_HISTORY 則，超過就從最舊的刪
    const trimmed = history.slice(-MAX_HISTORY);
    await kv.put(userId, JSON.stringify(trimmed), { expirationTtl: 60 * 60 * 3 }); // 3小時後清除
  } catch (e) { console.error('KV save error:', e); }
}

async function isManualMode(kv, userId) {
  try {
    const val = await kv.get(`manual:${userId}`);
    return val === '1';
  } catch { return false; }
}

async function setManualMode(kv, userId, isManual) {
  try {
    if (isManual) {
      await kv.put(`manual:${userId}`, '1'); // 無過期，直到切回 bot
    } else {
      await kv.delete(`manual:${userId}`);
    }
  } catch (e) { console.error('KV manual mode error:', e); }
}

async function handleEvents(events, env) {
  for (const event of events) {
    const userId = event.source && event.source.userId;

    // 偵測 LINE 切換手動/自動模式
    if (event.type === 'chatControl') {
      if (userId) {
        const switchTo = event.chatControl && event.chatControl.switchTo;
        if (switchTo === 'human') {
          await setManualMode(env.CHAT_HISTORY, userId, true);
          console.log(`Manual mode ON for ${userId}`);
        } else if (switchTo === 'bot') {
          await setManualMode(env.CHAT_HISTORY, userId, false);
          console.log(`Manual mode OFF for ${userId}`);
        }
      }
      continue;
    }

    // 群組/聊天室訊息一律不處理（避免在群組中自動回覆）
    if (event.source && (event.source.type === 'group' || event.source.type === 'room')) continue;

    if (event.type !== 'message' || event.message.type !== 'text') continue;
    if (event.source && event.source.type === 'bot') continue;

    const userText = event.message.text?.trim() ?? '';
    if (!userText) continue;

    // ── 管理員記帳路由（限定 ADMIN_LINE_USER_ID，不受 global:bot_off 影響）──
    if (env.ADMIN_LINE_USER_ID && userId === env.ADMIN_LINE_USER_ID) {
      try { await handleAdminMessage(userText, event.replyToken, userId, env); } catch(e) { console.error('Admin handler error:', e); }
      continue;
    }

    // 全域關閉自動回覆（一般用戶）
    const globalOff = await env.CHAT_HISTORY.get('global:bot_off');
    if (globalOff === '1') continue;

    // 若目前是手動模式，不自動回覆
    if (userId && await isManualMode(env.CHAT_HISTORY, userId)) continue;

    console.log('[MSG] userId:', userId, '| text:', userText.slice(0, 30));

    // 若是選單按鈕觸發的預設文字，跳過不回覆（LINE 本身已有預設回應）
    if (MENU_SKIP_TEXTS.includes(userText)) continue;
    const replyToken = event.replyToken;
    const isGroupClass = GROUP_CLASS_KEYWORDS.some(k => userText.includes(k));
    const isPilatesIntro = PILATES_INTRO_KEYWORDS.some(k => userText.includes(k));
    const isWeightIntro = WEIGHT_INTRO_KEYWORDS.some(k => userText.includes(k));

    try {
      // 取出歷史對話
      const history = userId ? await getHistory(env.CHAT_HISTORY, userId) : [];

      const reply = await askClaude(userText, history, env.ANTHROPIC_API_KEY);

      // 儲存新的對話記錄
      if (userId) {
        history.push({ role: 'user', content: userText });
        history.push({ role: 'assistant', content: reply });
        await saveHistory(env.CHAT_HISTORY, userId, history);
      }

      let imageUrl = null;
      if (isGroupClass) imageUrl = LINE_MENU_IMAGE_URL;
      else if (isPilatesIntro) imageUrl = PILATES_INTRO_IMAGE_URL;
      else if (isWeightIntro) imageUrl = WEIGHT_INTRO_IMAGE_URL;

      if (imageUrl) {
        try {
          await sendReplyMessages(replyToken, [
            { type: 'text', text: reply },
            { type: 'image', originalContentUrl: imageUrl, previewImageUrl: imageUrl }
          ], env.LINE_CHANNEL_ACCESS_TOKEN);
        } catch (imgErr) {
          // 圖片發送失敗，改只傳文字
          console.error('Image send failed, falling back to text:', imgErr.message);
          await sendReply(replyToken, reply, env.LINE_CHANNEL_ACCESS_TOKEN);
        }
      } else {
        await sendReply(replyToken, reply, env.LINE_CHANNEL_ACCESS_TOKEN);
      }
    } catch (err) {
      // 靜默失敗，不送備用訊息（避免選單點按觸發垃圾回覆）
      console.error('Error handling event:', err.message || err);
    }
  }
}

async function askClaude(userMessage, history, apiKey) {
  // 過濾掉 content 為空的舊歷史（KV 損壞保護）
  const cleanHistory = history.filter(m => m && m.content && m.content.trim() !== '');
  const messages = [...cleanHistory, { role: 'user', content: userMessage }];
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-haiku-5-5',
      max_tokens: 2048,
      system: SYSTEM_PROMPT,
      messages
    })
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Claude API error: ${res.status} ${err}`);
  }

  const data = await res.json();
  const text = data.content?.find(b => b.type === 'text')?.text;
  if (!text || text.trim() === '') throw new Error(`Empty response from Claude. stop_reason: ${data.stop_reason}, content: ${JSON.stringify(data.content)}`);
  return text;
}

async function sendReplyMessages(replyToken, messages, accessToken) {
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${accessToken}` },
    body: JSON.stringify({ replyToken, messages })
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`LINE reply error: ${res.status} ${err}`);
  }
}

async function sendReply(replyToken, text, accessToken) {
  const res = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      replyToken,
      messages: [{ type: 'text', text }]
    })
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`LINE reply error: ${res.status} ${err}`);
  }
}

async function verifySignature(bodyBuffer, signature, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, bodyBuffer);
  const bytes = new Uint8Array(sig);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return signature?.trim() === btoa(bin);
}
