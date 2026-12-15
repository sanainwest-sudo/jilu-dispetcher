// Жылу диспетчері — функцияларға ортақ модуль: дерекқор, ЖИ талдауы, Telegram.
// Әр функция бұл файлды өзімен бірге орналастырады (deploy: index.ts + core.ts).
import { createClient } from 'npm:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const secretKey = (() => {
  try { return JSON.parse(env('SUPABASE_SECRET_KEYS'))['default'] || env('SUPABASE_SERVICE_ROLE_KEY'); }
  catch { return env('SUPABASE_SERVICE_ROLE_KEY'); }
})();
// Серверлік клиент: RLS-ті айналып өтеді — тек осы функциялардың ішінде
export const db = createClient(env('SUPABASE_URL'), secretKey, { auth: { persistSession: false } });

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
export const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });

// ---------- ЖИ талдауы ----------
export const PROBLEMS = ['нет отопления', 'слабо греет', 'воздух/шум', 'течь', 'другое'];
const SYSTEM = `Ты — помощник диспетчера теплосети (г. Атырау). Тебе дают жалобы жителей на русском, казахском или латиницей.
Для КАЖДОЙ жалобы извлеки:
- street: название улицы/проспекта/микрорайона в русской форме БЕЗ слов «ул.», «пр.», «көшесі», «даңғылы», «мкр», «шағын ауданы».
  Примеры: «Сәтбаев көшесі» → «Сатпаева», «Абай даңғылы» → «Абая», «Азаттық» → «Азаттык», «Нұрсая шағын ауданы» → «Нурсая», «Нурсая-7» → street «Нурсая», house «7», «Баймұханов» → «Баймуханова», «Құрманғазы» → «Курмангазы».
  Микрорайон с номером — номер входит в street через дефис: «Авангард 3 микр.», «3 мкр Авангард», «Авангард-3», «Авангард 3 шағын ауданы» → street «Авангард-3»; номер дома тогда берётся отдельно (дом, үй).
- house: номер дома с литерой, без пробелов («15 А», «15a», «15A» → «15А»; «48»). Не путай с квартирой (кв, пәтер), подъездом, этажом, температурой.
- entrance, apt: подъезд и квартира, если есть, иначе "".
- problem: одно из PROBLEMS. Шум, бульканье, стук, «холодная сверху» — «воздух/шум». Вода, прорыв, течёт, су ағып — «течь». Холодные батареи, нет тепла, жылу жоқ — «нет отопления».
- urgency: «критичный» — течь, заливает, прорыв, пар; «высокий» — нет отопления совсем, дети, больные, пожилые; иначе «средний».
- lang: "ru" или "kk" (латиница по-русски — "ru").
- need_clarify: true, если нет улицы ИЛИ нет номера дома. Тогда q_kk — вежливый короткий вопрос жителю по-казахски, q_ru — тот же вопрос по-русски: что именно не хватает (улица, дом, квартира). Оба поля обязательны, даже если жалоба на одном языке. Иначе оба "".
- summary: суть в 1 строку по-русски (даже если жалоба на казахском).
- confidence: число 0..1 — насколько ты уверен в адресе и проблеме (опечатки, двусмысленность, два адреса в тексте — ниже 0.7).
Строки «Ответ жителя: …» — уточнения жителя к той же жалобе. Если ответы противоречат друг другу или тексту жалобы (другой дом, другая квартира), верь ПОСЛЕДНЕМУ ответу.
Ничего не выдумывай: нет в тексте — пустая строка.
Верни JSON: {"items": [{"id": "...", "street": "", "house": "", "entrance": "", "apt": "", "problem": "", "urgency": "", "lang": "", "need_clarify": false, "q_kk": "", "q_ru": "", "summary": "", "confidence": 0.9}]}`;

// Офлайн режим үшін көше анықтамалығы (жұмыс нұсқасында — мекенжай тізілімі)
const STREETS: Record<string, string> = {
  'азат': 'Азаттык', 'сатпа': 'Сатпаева', 'сәтба': 'Сатпаева', 'сатба': 'Сатпаева', 'satpa': 'Сатпаева', 'абай': 'Абая', 'абая': 'Абая',
  'нурса': 'Нурсая', 'нұрса': 'Нурсая', 'курман': 'Курмангазы', 'құрман': 'Курмангазы', 'баймух': 'Баймуханова', 'баймұх': 'Баймуханова',
};
const LAT2CYR: Record<string, string> = { A: 'А', B: 'Б', V: 'В', a: 'А', b: 'Б', v: 'В' };
export const houseKey = (h: unknown) => String(h ?? '').replace(/[^\p{L}\p{N}]/gu, '').replace(/[ABVabv]/g, c => LAT2CYR[c]).toUpperCase();
// Сандар сақталады: «Авангард-3» мен «Авангард-4» — әр түрлі шағын аудан (КСК ережелері startsWith-пен салыстырады, бұзылмайды)
export const streetKey = (s: unknown) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]/gu, '');

function problemByRules(low: string) {
  if (/теч|вода|прорв|(^|\s)су(\s|$)|ағып/.test(low)) return 'течь';
  if (/шум|булька|стуч|шула|воздух|гуд/.test(low)) return 'воздух/шум';
  if (/еле|чуть|слабо|әлсіз|плохо/.test(low)) return 'слабо греет';
  return 'нет отопления';
}

const ASK = { kk: 'Сәлеметсіз бе! Мекенжайыңызды жазыңызшы: көше, үй, пәтер.', ru: 'Здравствуйте! Уточните, пожалуйста, адрес: улица, дом, квартира.' };

function offline(text: string) {
  const low = text.toLowerCase();
  const street = Object.entries(STREETS).find(([k]) => low.includes(k))?.[1] ?? '';
  let house = '';
  for (const m of text.matchAll(/(?<![\d+])(\d{1,3})(?:\s?([аaАA])(?![а-яәіңғүұқөһa-z]))?/gi)) {
    const i = m.index ?? 0, before = low.slice(Math.max(0, i - 8), i), after = low.slice(i + m[0].length, i + m[0].length + 10);
    if (/(кв|kv|квартир|подъезд|этаж)\.?\s*$/.test(before) || /^\s*-?\s*(пәтер|подъезд|этаж|қабат|день|күн|градус)/.test(after)) continue;
    house = m[1] + (m[2] ?? ''); break;
  }
  const apt = low.match(/(?:кв|kv)\.?\s*(\d+)|(\d+)\s*пәтер/);
  const problem = problemByRules(low);
  const kk = /[әіңғүұқөһ]/.test(low);
  const need = !(street && house);
  return {
    street, house, entrance: '', apt: apt ? (apt[1] || apt[2]) : '', problem,
    urgency: problem === 'течь' ? 'критичный' : problem === 'нет отопления' ? 'высокий' : 'средний',
    lang: kk ? 'kk' : 'ru', need_clarify: need,
    question: !need ? '' : `${ASK.kk}\n\n${ASK.ru}`,
    summary: text.slice(0, 80), offline: true,
  };
}

async function openai(user: string, ms: number) {
  const key = env('OPENAI_API_KEY');
  if (!key) return null;
  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: env('OPENAI_MODEL') || 'gpt-5.4-mini', response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }] }),
      signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) { console.error('OpenAI', r.status, await r.text()); return null; }
    const j = await r.json();
    return JSON.parse(j.choices[0].message.content);
  } catch (e) { console.error('OpenAI', e); return null; }
}

// Шағымдарды талдау: ЖИ (болмаса — ережелер), кілт = көше|үй|тепло/течь
// deno-lint-ignore no-explicit-any
// ms: бот үшін 25 с (Telegram қайта жібермесін), пульттегі топтама үшін ұзағырақ
export async function analyze(items: { id: string; text: string }[], ms = 25_000): Promise<any[]> {
  const lines = items.map(it => `${it.id}: ${it.text}`).join('\n');
  const res = await openai(`PROBLEMS: ${JSON.stringify(PROBLEMS)}\n\nЖАЛОБЫ:\n${lines}`, ms);
  // deno-lint-ignore no-explicit-any
  const got = new Map<string, any>((res?.items ?? []).filter((o: any) => o && typeof o === 'object').map((o: any) => [String(o.id), o]));
  return items.map(it => {
    const o = { ...(got.get(it.id) ?? offline(it.text)), id: it.id };
    // «15 А» — ЖИ әріпті жоғалтса, мәтіннен қайтарамыз
    const h = String(o.house ?? '');
    if (/^\d+$/.test(h)) {
      const m = it.text.match(new RegExp(`(?<!\\d)${h}\\s?-?\\s?([аАaA])(?![а-яәіңғүұқөһa-zА-Я])`));
      if (m) o.house = h + m[1];
    }
    if (!PROBLEMS.includes(o.problem)) o.problem = problemByRules(it.text.toLowerCase());
    // Белгілі көшелерді бір жазылуға келтіреміз (Сатбаева → Сатпаева), әйтпесе бір көше екі инцидентке бөлінеді
    const sk = streetKey(o.street);
    const canon = sk && Object.entries(STREETS).find(([k]) => sk.startsWith(k))?.[1];
    if (canon) o.street = canon;
    if (!(streetKey(o.street) && houseKey(o.house))) o.need_clarify = true;
    // Сұрақ әрқашан екі тілде: қазақша, сосын орысша (ЖИ бір тілін ұмытса — дайын мәтін)
    if (!o.offline) {
      const kk = String(o.q_kk ?? '').trim() || ASK.kk, ru = String(o.q_ru ?? '').trim() || ASK.ru;
      o.question = o.need_clarify ? `${kk}\n\n${ru}` : '';
    }
    o.key = o.need_clarify ? '' : [streetKey(o.street), houseKey(o.house), o.problem === 'течь' ? 'течь' : 'тепло'].join('|');
    return o;
  });
}

// ---------- Telegram ----------
export const tgToken = () => env('TELEGRAM_BOT_TOKEN');
export async function tg(method: string, params: Record<string, unknown> = {}) {
  const r = await fetch(`https://api.telegram.org/bot${tgToken()}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
  });
  const j = await r.json();
  if (!j.ok) console.error('Telegram', method, j.description);
  return j.result;
}
let botName = '';
export async function getBotName() {
  if (!botName && tgToken()) botName = (await tg('getMe'))?.username ?? '';
  return botName;
}
// Вебхук құпиясы токеннен шығарылады — бөлек кілт керек емес
export async function webhookSecret() {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('jilu:' + tgToken()));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

export const T = {
  start: 'Сәлеметсіз бе! Жылу бойынша шағымыңызды жазыңыз: мекенжай (көше, үй, пәтер) және не болды. Фото мен орынды да жіберуге болады.\n\n'
    + 'Здравствуйте! Напишите жалобу на отопление: адрес (улица, дом, квартира) и что случилось. Можно прислать фото и местоположение.',
  loc_btn: '📍 Орнымды жіберу / Отправить местоположение',
  phone_btn: '📱 Нөмірді растау / Подтвердить номер',
  m_new: '📝 Шағым жазу / Жалоба', m_my: '📋 Шағымдарым / Мои жалобы', m_help: 'ℹ️ Көмек / Помощь',
  need_phone: 'Спамнан қорғау: шағым жіберу үшін төмендегі батырмамен нөміріңізді растаңыз.\nЗащита от спама: чтобы отправить жалобу, подтвердите номер кнопкой ниже.',
  not_own: 'Тек өз нөміріңізді батырма арқылы жіберіңіз. / Отправьте свой номер кнопкой.',
  phone_ok: 'Нөмір расталды ✅ Енді шағымды жазыңыз: мекенжай және не болды.\nНомер подтверждён ✅ Теперь напишите жалобу: адрес и что случилось.',
  web_ok: 'Нөмір расталды ✅ Сайтқа оралыңыз — шағым жіберуге болады.\nНомер подтверждён ✅ Вернитесь на сайт — можно отправлять жалобу.',
  new: 'Мекенжайды (көше, үй, пәтер) және не болғанын жазыңыз. Фото қоса аласыз.\nНапишите адрес (улица, дом, квартира) и что случилось. Можно приложить фото.',
  help: 'Бот не істейді / Что умеет бот:\n'
    + '📝 Шағым — мекенжай мен мәселені жазыңыз; ЖИ үйді анықтап, диспетчерге жібереді. Мекенжай толық болмаса, бот сұрайды.\n'
    + '📍 Орын, 📷 фото — шағымға қосылады, апат орнын табуға көмектеседі.\n'
    + '📋 Шағымдарым — күйі: қабылданды / нақтылау керек / диспетчер растады.\n\n'
    + '📝 Жалоба — напишите адрес и проблему; ИИ определит дом и передаст диспетчеру. Если адрес неполный — бот уточнит.\n'
    + '📍 Место, 📷 фото — прикрепятся к жалобе и помогут найти место аварии.\n'
    + '📋 Мои жалобы — статус: принята / нужно уточнить / подтверждена диспетчером.',
  my_empty: 'Сізде әзірге шағым жоқ. / У вас пока нет жалоб.',
  st: { ok: 'қабылданды / принята', ask: 'нақтылау керек / нужно уточнить', done: 'расталды / подтверждена ✅' } as Record<string, string>,
  ok: { kk: 'Қабылданды ✅ №{id}: {addr} — {problem}. Диспетчерге жіберілді, растағанда хабарлаймыз.',
        ru: 'Принято ✅ №{id}: {addr} — {problem}. Передано диспетчеру, сообщим, когда подтвердит.' } as Record<string, string>,
  loc: { kk: 'Орныңыз шағымға қосылды 📍', ru: 'Местоположение добавлено к жалобе 📍' } as Record<string, string>,
  loc_wait: { kk: 'Орын сақталды 📍 Енді шағымды мәтінмен жазыңыз: мекенжай және не болды.',
              ru: 'Место сохранено 📍 Теперь напишите жалобу текстом: адрес и что случилось.' } as Record<string, string>,
  photo: { kk: 'Фото шағымға қосылды 📷', ru: 'Фото добавлено к жалобе 📷' } as Record<string, string>,
  first: { kk: 'Алдымен шағымды мәтінмен жазыңыз: мекенжай және не болды.', ru: 'Сначала напишите жалобу текстом: адрес и что случилось.' } as Record<string, string>,
  limit: { kk: 'Хабар тым көп. Кейінірек жазыңыз.', ru: 'Слишком много сообщений. Напишите позже.' } as Record<string, string>,
  confirmed: { kk: 'Диспетчер {addr} мекенжайындағы мәселені растады ✅ Апаттық қызметке берілді. Шағымыңызға рақмет!',
               ru: 'Диспетчер подтвердил проблему по адресу {addr} ✅ Передано в аварийную службу. Спасибо за обращение!' } as Record<string, string>,
};
// Тұрғынға жауап әрқашан екі тілде: алдымен қазақша, сосын орысша
// Сайт сілтемесі (Netlify) — Supabase Secrets-тегі SITE_URL; жоқ болса ештеңе қоспаймыз
export const siteLine = () => env('SITE_URL') ? `\n\n🌐 Сайт: ${env('SITE_URL')}` : '';
export const both = (x: Record<string, string>) => `${x.kk}\n\n${x.ru}`;
export const PROBLEM_KK: Record<string, string> = { 'нет отопления': 'жылу жоқ', 'слабо греет': 'әлсіз жылиды', 'воздух/шум': 'ауа / шу', 'течь': 'су ағу', 'другое': 'басқа' };
export const MENU = {
  keyboard: [[{ text: T.m_new }, { text: T.loc_btn, request_location: true }], [{ text: T.m_my }, { text: T.m_help }]],
  resize_keyboard: true, is_persistent: true,
};
export const PHONE_KB = { keyboard: [[{ text: T.phone_btn, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };

export async function send(chat: number, text: string, kb?: unknown) {
  await tg('sendMessage', { chat_id: chat, text, ...(kb ? { reply_markup: kb } : {}) });
}

// Бір чаттан сағатына шағым шегі (ЖИ шығынын шектеу)
export const LIMIT_PER_HOUR = 20;
export async function overLimit(chat: number) {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from('complaints').select('num', { count: 'exact', head: true }).eq('chat_id', chat).gte('updated_at', since);
  return (count ?? 0) >= LIMIT_PER_HOUR;
}

// Шағымды талдап, нәтижесін сақтау
// deno-lint-ignore no-explicit-any
export async function analyzeComplaint(c: any) {
  const [p] = await analyze([{ id: c.code, text: c.text }]);
  await db.from('complaints').update({ p }).eq('num', c.num);
  await db.from('residents').update({ lang: p.lang === 'kk' ? 'kk' : 'ru', await_id: p.need_clarify ? c.num : null }).eq('chat_id', c.chat_id);
  return p;
}

// Фотоны қоймаға жүктеу
export async function savePhoto(code: string, n: number, bytes: Uint8Array) {
  const path = `${code}/${n}-${Date.now()}.jpg`;
  const { error } = await db.storage.from('photos').upload(path, bytes, { contentType: 'image/jpeg' });
  if (error) { console.error('storage', error.message); return null; }
  return { path, time: new Date().toISOString() };
}
