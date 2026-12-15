// Тұрғын сайты және диспетчер пульті (analyze, notify — тек кірген диспетчер).
// Тұрғын сайты: нөмір Telegram арқылы расталады, сосын шағым (фото, орын, нақтылау)
import { analyze, analyzeComplaint, CORS, db, getBotName, json, overLimit, savePhoto, send, T } from './core.ts';

const MAX_PHOTO = 6_000_000; // base64 жолының ұзындығы

async function session(code: unknown) {
  if (typeof code !== 'string' || code.length < 10) return null;
  const { data } = await db.from('web_sessions').select('*').eq('code', code).maybeSingle();
  return data?.verified_at ? data : null;
}

async function isDispatcher(req: Request) {
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return false;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return false;
  const { data: d } = await db.from('dispatchers').select('user_id').eq('user_id', data.user.id).maybeSingle();
  return !!d;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST керек' }, 405);
  // deno-lint-ignore no-explicit-any
  let d: any;
  try { d = await req.json(); } catch { return json({ error: 'JSON керек' }, 400); }

  if (d.action === 'start') {
    const bot = await getBotName();
    if (!bot) return json({ error: 'Бот қосылмаған' }, 503);
    const code = [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 20);
    await db.from('web_sessions').insert({ code });
    return json({ code, link: `https://t.me/${bot}?start=web_${code}` });
  }

  if (d.action === 'status') {
    const s = await session(d.code);
    return json({ verified: !!s, phone: s ? s.phone.slice(0, 5) + '***' + s.phone.slice(-2) : '' });
  }

  if (d.action === 'complaint') {
    const s = await session(d.code);
    if (!s) return json({ error: 'Нөмір расталмаған / Номер не подтверждён' }, 403);
    if (await overLimit(s.chat_id)) return json({ error: 'Хабар тым көп / Слишком много сообщений' }, 429);
    const text = String(d.text ?? '').trim().slice(0, 1000);
    if (!text) return json({ error: 'Мәтін бос / Пустой текст' }, 400);
    const lat = Number.isFinite(d.lat) ? d.lat : null, lon = Number.isFinite(d.lon) ? d.lon : null;
    // deno-lint-ignore no-explicit-any
    let c: any;
    if (d.num) {  // нақтылау сұрағына жауап — тек өз шағымы
      const { data } = await db.from('complaints').select('*').eq('num', d.num).eq('chat_id', s.chat_id).maybeSingle();
      if (!data) return json({ error: 'Шағым табылмады' }, 404);
      ({ data: c } = await db.from('complaints').update({ text: `${data.text}\nОтвет жителя: ${text}`, ...(lat !== null ? { lat, lon } : {}) })
        .eq('num', data.num).select().single());
    } else {
      ({ data: c } = await db.from('complaints').insert({ channel: 'Сайт', chat_id: s.chat_id, phone: s.phone, text, lat, lon }).select().single());
    }
    const img = String(d.photo ?? '');
    if (img.startsWith('data:image/jpeg;base64,') && img.length < MAX_PHOTO) {
      const bytes = Uint8Array.from(atob(img.split(',', 2)[1]), ch => ch.charCodeAt(0));
      const ph = await savePhoto(c.code, (c.photos?.length ?? 0) + 1, bytes);
      if (ph) await db.from('complaints').update({ photos: [...(c.photos ?? []), ph] }).eq('num', c.num);
    }
    const p = await analyzeComplaint(c);
    return json({ num: c.num, id: c.code, need_clarify: p.need_clarify, question: p.question ?? '',
      addr: `${p.street ?? ''} ${p.house ?? ''}`.trim(), problem: p.problem, lang: p.lang });
  }
  if (d.action === 'analyze' || d.action === 'notify') {
    if (!(await isDispatcher(req))) return json({ error: 'Тек диспетчер / Только диспетчер' }, 401);
  }
  if (d.action === 'analyze') {
    const items = (Array.isArray(d.items) ? d.items : []).slice(0, 80)
      .map((t: { id: unknown; text: unknown }) => ({ id: String(t.id), text: String(t.text).slice(0, 2000) }));
    const res = await analyze(items, 110_000);
    return json({ items: res, offline: res.some(o => o.offline) });
  }

  if (d.action === 'notify') {
    const nums = (Array.isArray(d.nums) ? d.nums : []).map(Number).filter(Number.isFinite).slice(0, 200);
    const addr = String(d.addr ?? '').slice(0, 100);
    if (!nums.length) return json({ sent: 0 });
    const { data: rows } = await db.from('complaints').update({ status: 'confirmed' }).in('num', nums).select('chat_id');
    const chats = [...new Set((rows ?? []).map(r => r.chat_id).filter(Boolean))];
    for (const chat of chats) {
      const { data: r } = await db.from('residents').select('lang').eq('chat_id', chat).maybeSingle();
      await send(chat, T.confirmed[r?.lang === 'kk' ? 'kk' : 'ru'].replace('{addr}', addr));
    }
    return json({ sent: chats.length });
  }
  return json({ error: 'action белгісіз' }, 400);
});
