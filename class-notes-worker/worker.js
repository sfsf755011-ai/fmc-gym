// FMC 課堂錄音 → Gemini 語音辨識＋自動分欄
// 前端送 base64 音檔 + Firebase idToken；金鑰只放在這裡的 secret（GEMINI_API_KEY）。
const FIREBASE_API_KEY = 'AIzaSyDucRW7PkE3yQUqq3k9a2qG3c47dMY9Dio'; // 公開的 web key
const COACH_RE = /^(shian|apple|sherry|jay|jenny|yoyo|dolly|elly)@fmc\.local$/;
const ORIGINS = ['https://sfsf755011-ai.github.io', 'http://localhost:8765'];
const MAX_AUDIO_B64 = 18 * 1024 * 1024; // Gemini 單次請求上限約 20MB

const FIELDS = {
  transcript: '逐字稿（整理過的繁體中文，保留重點，去掉口頭禪與重複）',
  evaluation: '評估結果。有提到各關節活動角度就寫進來（例如「右髖內旋 30°」），沒提到就留空字串',
  sideLying: '側臥介入。只能填「左」「右」「雙側」或空字串',
  ghope: 'ghope。提到左或右側躺、左或右臀大肌相關的內容，連同左右一起記錄',
  condition: '身體狀況（疼痛、緊繃、疲勞、傷病、睡眠等學員狀態）',
  movementIssue: '動作問題（動作代償、控制不佳、姿勢問題等）',
  homework: '回家作業（要學員回家練的動作、次數、提醒）',
  other: '其他。以上都放不進去、但值得記錄的內容（例如上課內容摘要、下次課重點）',
};

function cors(req) {
  const o = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}
function json(req, obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });
}

async function verifyCoach(idToken) {
  if (!idToken) return null;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + FIREBASE_API_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
  });
  if (!r.ok) return null;
  const email = (((await r.json()).users || [])[0] || {}).email || '';
  return COACH_RE.test(email) ? email : null;
}

function buildPrompt(studentName) {
  const lines = Object.entries(FIELDS).map(([k, v]) => `- ${k}：${v}`).join('\n');
  return `你是健身教練的課後紀錄助理。以下是教練錄下的口述，內容是在說明學員「${studentName || '（未提供）'}」這堂課的狀況。
請先辨識語音（台灣國語，可能夾雜英文與解剖／訓練術語），再依內容分配到下列欄位，全部用繁體中文。

${lines}

規則：
1. 只能整理錄音裡真的有說的內容，不可推測或補充；沒提到的欄位一律回傳空字串。
2. 左右不可搞混，錄音說左就寫左、說右就寫右。
3. 數字、角度、次數、重量要照實記錄。
4. 每個欄位寫成簡短條列（用「、」或換行分隔），不要寫成長篇文章。
5. 同一段內容只放進最適合的一個欄位。`;
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    const url = new URL(req.url);
    if (req.method !== 'POST' || url.pathname !== '/analyze') return json(req, { error: 'not found' }, 404);
    if (!ORIGINS.includes(req.headers.get('Origin') || '')) return json(req, { error: 'forbidden' }, 403);

    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!(await verifyCoach(token))) return json(req, { error: '請重新登入' }, 401);
    if (!env.GEMINI_API_KEY) return json(req, { error: '伺服器尚未設定 GEMINI_API_KEY' }, 500);

    let body;
    try { body = await req.json(); } catch (e) { return json(req, { error: '格式錯誤' }, 400); }
    const audio = body.audio, mime = String(body.mime || 'audio/webm').split(';')[0];
    if (!audio || typeof audio !== 'string') return json(req, { error: '沒有收到音檔' }, 400);
    if (audio.length > MAX_AUDIO_B64) return json(req, { error: '錄音太長，請分段錄（約 15 分鐘內）' }, 413);

    const props = {};
    Object.keys(FIELDS).forEach(k => { props[k] = { type: 'STRING' }; });
    const models = [env.GEMINI_MODEL, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'].filter(Boolean);
    const payload = JSON.stringify({
      contents: [{ parts: [{ text: buildPrompt(String(body.studentName || '').slice(0, 40)) }, { inline_data: { mime_type: mime, data: audio } }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: { type: 'OBJECT', properties: props, required: Object.keys(FIELDS) },
      },
    });
    let g = null, tried = [];
    for (const model of models) {
      const t0 = Date.now();
      try {
        g = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
          body: payload,
          signal: AbortSignal.timeout(45000),
        });
      } catch (e) { g = null; tried.push(model + ':timeout'); console.log('gemini', model, 'timeout/err', (Date.now() - t0) + 'ms'); continue; }
      console.log('gemini', model, g.status, (Date.now() - t0) + 'ms', 'audioB64=' + audio.length);
      if (g.ok) break;
      tried.push(model + ':' + g.status);
      // 404 模型不存在、429 額度/頻率、5xx 忙碌或暫時故障 → 換下一個模型；其他錯誤（400/403）直接回報
      if (![404, 429, 500, 502, 503, 504].includes(g.status)) break;
      if (g.status === 503 || g.status === 429) await new Promise(r => setTimeout(r, 1500));
    }
    if (!g) return json(req, { error: 'Gemini 沒有回應，請稍後再試（' + tried.join(', ') + '）' }, 504);
    if (!g.ok) {
      const t = await g.text();
      console.log('gemini error', g.status, t.slice(0, 500));
      return json(req, { error: 'Gemini 辨識失敗（' + g.status + '，已試：' + tried.join(', ') + '）' }, 502);
    }
    let out;
    try {
      const txt = (await g.json()).candidates[0].content.parts.map(p => p.text || '').join('');
      out = JSON.parse(txt);
    } catch (e) { return json(req, { error: 'Gemini 回傳格式異常，請重試' }, 502); }
    const clean = {};
    Object.keys(FIELDS).forEach(k => { clean[k] = String(out[k] || '').trim(); });
    if (!['左', '右', '雙側'].includes(clean.sideLying)) clean.sideLying = '';
    return json(req, { fields: clean });
  },
};
