// Тұрғын сайты және диспетчер пульті (analyze, notify — тек кірген диспетчер).
// Тұрғын сайты: тұрғын нөмірін өзі жазады, сосын шағым (фото, орын, нақтылау)
import { analyze, analyzeComplaint, both, CORS, db, getBotName, json, overLimit, PROBLEM_KK, savePhoto, send, T, tg } from './core.ts';

const MAX_PHOTO = 6_000_000; // base64 жолының ұзындығы

async function session(code: unknown) {
  if (typeof code !== 'string' || code.length < 10) return null;
  const { data } = await db.from('web_sessions').select('*').eq('code', code).maybeSingle();
  return data?.verified_at ? data : null;
}

// Сайттан Telegram-сыз шағым: бір нөмірден сағатына шек (спамды тежеу)
async function phoneOverLimit(phone: string) {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await db.from('complaints').select('num', { count: 'exact', head: true })
    .eq('phone', phone).is('chat_id', null).gte('updated_at', since);
  return (count ?? 0) >= 10;
}

// Кірген диспетчер (аты әрекеттер тарихына жазылады), әйтпесе null
async function dispatcherOf(req: Request) {
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return null;
  const { data } = await db.auth.getUser(jwt);
  if (!data?.user) return null;
  const { data: d } = await db.from('dispatchers').select('user_id, name, role').eq('user_id', data.user.id).maybeSingle();
  // Тек диспетчер: әкімдік рөлі (тек оқу) жібере де, растай да алмайды
  return d && d.role === 'dispatcher' ? { id: d.user_id, name: d.name || data.user.email?.split('@')[0] || '' } : null;
}

// КСК-ға / сантехникке тапсырма: екі тілде, «Қабылдадым / Орындалды» батырмаларымен
// deno-lint-ignore no-explicit-any
function taskText(inc: any, by: string, note: string) {
  const L = (s: unknown) => String(s ?? '').slice(0, 300);
  const map = Number.isFinite(inc.lat) ? `\n🗺 https://www.google.com/maps?q=${inc.lat},${inc.lon}` : '';
  return `🔥 Жаңа тапсырма / Новая заявка\n📍 ${L(inc.title)}\n`
    + `⚠️ ${L(PROBLEM_KK[inc.problem] ?? inc.problem)} / ${L(inc.problem)} · ${L(inc.urgency)}\n`
    + `👥 ${Number(inc.count) || 1} шағым / жалоб${inc.apts ? ` · пәтер/кв: ${L(inc.apts)}` : ''}${inc.entr ? ` · подъезд: ${L(inc.entr)}` : ''}`
    + `${inc.gist ? `\n💬 ${L(inc.gist)}` : ''}${map}${note ? `\n📝 ${note}` : ''}\n👤 Диспетчер: ${by}`;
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
    // Сайттан: Telegram растауынсыз, тұрғын нөмірін өзі жазады (+77XXXXXXXXX). Ескі сессия коды да жұмыс істей береді.
    // deno-lint-ignore no-explicit-any
    let s: any = d.code ? await session(d.code) : null;
    if (!s) {
      const phone = String(d.phone ?? '');
      if (!/^\+77\d{9}$/.test(phone)) return json({ error: 'Нөмірді толық жазыңыз / Укажите номер полностью' }, 400);
      s = { chat_id: null, phone };
    }
    if (s.chat_id ? await overLimit(s.chat_id) : await phoneOverLimit(s.phone)) return json({ error: 'Хабар тым көп / Слишком много сообщений' }, 429);
    const text = String(d.text ?? '').trim().slice(0, 1000);
    if (!text) return json({ error: 'Мәтін бос / Пустой текст' }, 400);
    const lat = Number.isFinite(d.lat) ? d.lat : null, lon = Number.isFinite(d.lon) ? d.lon : null;
    // deno-lint-ignore no-explicit-any
    let c: any;
    if (d.num) {  // нақтылау сұрағына жауап — тек өз шағымы
      const own = db.from('complaints').select('*').eq('num', d.num);
      const { data } = await (s.chat_id ? own.eq('chat_id', s.chat_id) : own.is('chat_id', null).eq('phone', s.phone)).maybeSingle();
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
  // Сайттағы тұрғын: орындалған шағымдарына пікір сұрағы (тек өз нөмірі + браузердегі шағым нөмірлері)
  if (d.action === 'myfeedback' || d.action === 'feedback') {
    const phone = String(d.phone ?? '');
    if (!/^\+77\d{9}$/.test(phone)) return json({ error: 'phone' }, 400);
    if (d.action === 'myfeedback') {
      const nums = (Array.isArray(d.nums) ? d.nums : []).map(Number).filter(Number.isFinite).slice(0, 30);
      if (!nums.length) return json({ items: [] });
      const { data } = await db.from('feedback').select('id, num, ok, complaints!inner(code, phone, p)')
        .in('num', nums).is('ok', null).is('chat_id', null).eq('complaints.phone', phone);
      // deno-lint-ignore no-explicit-any
      return json({ items: (data ?? []).map((f: any) => ({ id: f.id, code: f.complaints.code,
        addr: `${f.complaints.p?.street ?? ''} ${f.complaints.p?.house ?? ''}`.trim() })) });
    }
    const { data: f } = await db.from('feedback').select('id, complaints!inner(phone)').eq('id', Number(d.id)).is('chat_id', null)
      .eq('complaints.phone', phone).maybeSingle();
    if (!f) return json({ error: 'not found' }, 404);
    await db.from('feedback').update({ ok: !!d.ok, comment: String(d.comment ?? '').trim().slice(0, 500) || null, answered_at: new Date().toISOString() })
      .eq('id', f.id);
    return json({ ok: true });
  }

  // deno-lint-ignore no-explicit-any
  let me: any = null;
  if (d.action === 'analyze' || d.action === 'notify' || d.action === 'dispatch') {
    me = await dispatcherOf(req);
    if (!me) return json({ error: 'Тек диспетчер / Только диспетчер' }, 401);
  }

  if (d.action === 'dispatch') {
    const inc = d.inc ?? {};
    const role = d.role === 'chair' ? 'chair' : 'plumber';
    const key = String(inc.key ?? '').slice(0, 200), note = String(d.note ?? '').trim().slice(0, 300);
    if (!key) return json({ error: 'Инцидент жоқ' }, 400);
    const { data: k } = await db.from('ksk').select('*').eq('id', String(d.ksk ?? '')).maybeSingle();
    if (!k) return json({ error: 'КСК табылмады' }, 404);
    const chat = role === 'chair' ? k.chair_chat : k.plumber_chat;
    if (!chat) {  // Telegram бот адамға бірінші жаза алмайды — алдымен ботқа сілтемемен кіру керек
      const bot = await getBotName();
      return json({ error: 'not_linked', link: `https://t.me/${bot}?start=ksk_${role === 'chair' ? k.chair_invite : k.plumber_invite}` }, 409);
    }
    const { data: act, error } = await db.from('incident_actions').insert({ key, title: String(inc.title ?? '').slice(0, 200), action: 'send',
      ksk_id: k.id, role, by_user: me.id, by_name: me.name, note: note || null }).select().single();
    if (error) return json({ error: error.message }, 500);
    const sent = await tg('sendMessage', { chat_id: chat, text: taskText(inc, me.name, note), reply_markup: { inline_keyboard: [
      [{ text: '✅ Қабылдадым / Принял', callback_data: `a:${act.id}:accept` }],
      [{ text: '🔧 Орындалды / Выполнено', callback_data: `a:${act.id}:done` }]] } });
    if (!sent) {  // жіберілмесе — тарихта қалмасын
      await db.from('incident_actions').delete().eq('id', act.id);
      return json({ error: 'Telegram жібермеді / Telegram не доставил' }, 502);
    }
    return json({ ok: true, id: act.id });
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
      await send(chat, both(T.confirmed).replaceAll('{addr}', addr));
    }
    return json({ sent: chats.length });
  }
  return json({ error: 'action белгісіз' }, 400);
});
