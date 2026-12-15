// Telegram вебхугы: тұрғынның хабары → нөмірді растау → шағым → ЖИ → жауап
import { analyzeComplaint, both, db, getBotName, MENU, overLimit, PHONE_KB, PROBLEM_KK, savePhoto, send, siteLine, T, tg, tgToken, webhookSecret } from './core.ts';

// deno-lint-ignore no-explicit-any
type Msg = any;

async function resident(chat: number) {
  const { data } = await db.from('residents').select('*').eq('chat_id', chat).maybeSingle();
  return data;
}
async function lastComplaint(chat: number) {
  const { data } = await db.from('complaints').select('*').eq('chat_id', chat).order('num', { ascending: false }).limit(1).maybeSingle();
  return data;
}

async function myList(chat: number) {
  const { data } = await db.from('complaints').select('code, created_at, p, status').eq('chat_id', chat).order('num', { ascending: false }).limit(5);
  if (!data?.length) return T.my_empty;
  return data.map(c => {
    const p = c.p ?? {};
    const st = c.status === 'confirmed' ? 'done' : p.need_clarify ? 'ask' : 'ok';
    const time = new Date(c.created_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Atyrau' });
    const addr = `${p.street ?? ''} ${p.house ?? ''}`.trim() || '—';
    return `№${c.code} · ${time} · ${addr}\n   ${T.st[st]}`;
  }).join('\n');
}

// ---------- КСК төрағасы / сантехник: ботқа қосылу және тапсырма батырмалары ----------
const KSK_T = {
  ok: { kk: '✅ Сіз «{name}» {role} ретінде қосылдыңыз. Диспетчер тапсырмалары осында келеді.', ru: '✅ Вы подключены как {role} «{name}». Заявки диспетчера будут приходить сюда.' },
  bad: { kk: 'Бұл нөмір осы КСК тізімінде жоқ. Диспетчерге хабарласыңыз.', ru: 'Этого номера нет в списке КСК. Свяжитесь с диспетчером.' },
  role: { chair: { kk: 'төраға', ru: 'председатель' }, plumber: { kk: 'сантехник', ru: 'сантехник' } } as Record<string, Record<string, string>>,
};
async function linkKsk(chat: number, phone: string, pend: { ksk: string; role: string }) {
  const { data: k } = await db.from('ksk').select('*').eq('id', pend.ksk).maybeSingle();
  if (!k) return;
  const want = pend.role === 'chair' ? k.chair_phone : k.plumber_phone;
  const digits = (x: string) => String(x ?? '').replace(/\D/g, '').slice(-10);
  if (want && digits(want) !== digits(phone)) return send(chat, both(KSK_T.bad), MENU);  // тізімдегі нөмір ғана
  await db.from('ksk').update(pend.role === 'chair' ? { chair_chat: chat } : { plumber_chat: chat }).eq('id', k.id);
  const fill = (s: string, l: string) => s.replace('{name}', k.name).replace('{role}', KSK_T.role[pend.role][l]);
  return send(chat, `${fill(KSK_T.ok.kk, 'kk')}\n\n${fill(KSK_T.ok.ru, 'ru')}`, MENU);
}

// ---------- Тұрғынның пікірі: «Орындалды» соң — «Мәселе шешілді ме?» ----------
const FB_T = {
  ask: { kk: '🔧 {addr} мекенжайында жұмыс орындалды. Мәселе шешілді ме?', ru: '🔧 По адресу {addr} работы выполнены. Проблема решена?' },
  yes: '👍 Иә, шешілді / Да, решена', no: '👎 Жоқ, шешілмеді / Нет, не решена',
  thanks: { kk: 'Рақмет! Пікіріңіз диспетчерге жетті.', ru: 'Спасибо! Ваш отзыв передан диспетчеру.' },
  why: { kk: 'Өкінішті. Не дұрыс емес — бір сөйлеммен жазыңыз (міндетті емес).', ru: 'Жаль. Напишите одной фразой, что не так (необязательно).' },
  saved: { kk: 'Жазып алдық, диспетчер қайта қарайды.', ru: 'Записали, диспетчер вернётся к заявке.' },
};
// Инцидентке шағымданған тұрғындарға сұрақ: Telegram-дағыларға — бот, сайттағыларға — сайт келесі ашылғанда көрсетеді
async function askResidents(key: string, title: string, doneId: number) {
  const { data: list } = await db.from('complaints').select('num, chat_id, channel').eq('p->>key', key);
  const seen = new Set<number>();
  for (const c of list ?? []) {
    if (c.chat_id && seen.has(c.chat_id)) continue;  // бір адамға бір сұрақ
    const { data: fb } = await db.from('feedback').insert({ num: c.num, key, done_id: doneId, chat_id: c.chat_id, channel: c.chat_id ? 'Telegram' : 'Сайт' })
      .select().single();
    if (!fb || !c.chat_id) continue;
    seen.add(c.chat_id);
    const addr = title.replace(/^[^\p{L}\p{N}]+/u, '');
    await tg('sendMessage', { chat_id: c.chat_id, text: `${FB_T.ask.kk.replace('{addr}', addr)}\n\n${FB_T.ask.ru.replace('{addr}', addr)}`,
      reply_markup: { inline_keyboard: [[{ text: FB_T.yes, callback_data: `f:${fb.id}:y` }], [{ text: FB_T.no, callback_data: `f:${fb.id}:n` }]] } });
  }
}
// deno-lint-ignore no-explicit-any
async function onFeedback(q: any) {
  const [, id, v] = String(q.data ?? '').split(':');
  const chat = q.message?.chat?.id;
  const answer = (text: string) => tg('answerCallbackQuery', { callback_query_id: q.id, text });
  const { data: fb } = await db.from('feedback').update({ ok: v === 'y', answered_at: new Date().toISOString() })
    .eq('id', Number(id)).eq('chat_id', chat).select().maybeSingle();
  if (!fb) return answer('?');
  await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (v === 'y') { await send(chat, both(FB_T.thanks), MENU); return answer('👍'); }
  await db.from('residents').update({ pending: { fb: fb.id } }).eq('chat_id', chat);  // келесі мәтін — себебі
  await send(chat, both(FB_T.why), MENU);
  return answer('👎');
}

// «Қабылдадым / Орындалды» — тапсырма алушы ғана баса алады
// deno-lint-ignore no-explicit-any
async function onCallback(q: any) {
  const [, id, act] = String(q.data ?? '').split(':');
  const answer = (text: string) => tg('answerCallbackQuery', { callback_query_id: q.id, text });
  if (!['accept', 'done'].includes(act)) return answer('?');
  const { data: s } = await db.from('incident_actions').select('*').eq('id', Number(id)).eq('action', 'send').maybeSingle();
  if (!s) return answer('Тапсырма табылмады / Заявка не найдена');
  const { data: k } = await db.from('ksk').select('*').eq('id', s.ksk_id).maybeSingle();
  const chat = q.message?.chat?.id;
  if (!k || chat !== (s.role === 'chair' ? k.chair_chat : k.plumber_chat)) return answer('Бұл тапсырма сізге емес / Заявка не вам');
  const { data: dup } = await db.from('incident_actions').select('id').eq('key', s.key).eq('action', act).eq('ksk_id', s.ksk_id).gt('id', s.id).limit(1);
  if (!dup?.length) {
    const who = [q.from?.first_name, q.from?.last_name].filter(Boolean).join(' ');
    const { data: row } = await db.from('incident_actions').insert({ key: s.key, title: s.title, action: act, ksk_id: s.ksk_id, role: s.role,
      by_name: `${k.name}${who ? ' · ' + who : ''}`.slice(0, 120) }).select().single();
    if (act === 'done' && row) await askResidents(s.key, s.title, row.id);
  }
  // Қабылдағаннан кейін тек «Орындалды» қалады, орындалғанда батырмалар жоғалады
  await tg('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id,
    reply_markup: { inline_keyboard: act === 'accept' ? [[{ text: '🔧 Орындалды / Выполнено', callback_data: `a:${s.id}:done` }]] : [] } });
  return answer(act === 'accept' ? '✅ Қабылданды / Принято' : '🔧 Орындалды / Выполнено');
}

async function verified(chat: number, phone: string) {
  const r = await resident(chat);
  await db.from('residents').update({ phone, verified_at: new Date().toISOString(), pending: null }).eq('chat_id', chat);
  const pend = r?.pending ?? {};
  if (pend.ksk) return linkKsk(chat, phone, pend);
  if (pend.web) {
    await db.from('web_sessions').update({ chat_id: chat, phone, verified_at: new Date().toISOString() }).eq('code', pend.web);
    return send(chat, T.web_ok, MENU);
  }
  await send(chat, T.phone_ok, MENU);
  if (pend.msg) await handle(pend.msg);
}

async function photoBytes(msg: Msg) {
  const info = await tg('getFile', { file_id: msg.photo.at(-1).file_id });
  const r = await fetch(`https://api.telegram.org/file/bot${tgToken()}/${info.file_path}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function handle(msg: Msg) {
  const chat: number = msg.chat.id;
  if (msg.chat.type !== 'private') return;
  const name = msg.from?.first_name ?? '';
  let r = await resident(chat);
  if (!r) {
    await db.from('residents').insert({ chat_id: chat, name });
    r = await resident(chat);
  }
  const text: string = String(msg.text ?? msg.caption ?? '').trim().slice(0, 1000);
  const cmd = text.split('@')[0].toLowerCase();

  if (text.startsWith('/start')) {
    const arg = text.slice(6).trim();
    if (arg.startsWith('ksk_')) {  // КСК төрағасы / сантехник шақыру сілтемесі
      const inv = arg.slice(4);
      const { data: k } = await db.from('ksk').select('id, chair_invite, plumber_invite').or(`chair_invite.eq.${inv.replace(/[^a-z0-9]/g, '')},plumber_invite.eq.${inv.replace(/[^a-z0-9]/g, '')}`).maybeSingle();
      if (k) {
        const pend = { ksk: k.id, role: k.chair_invite === inv ? 'chair' : 'plumber' };
        if (r.phone) return linkKsk(chat, r.phone, pend);
        await db.from('residents').update({ pending: pend }).eq('chat_id', chat);
        return send(chat, T.need_phone, PHONE_KB);
      }
    }
    if (arg.startsWith('web_')) {
      const code = arg.slice(4);
      const { data: ws } = await db.from('web_sessions').select('code').eq('code', code).maybeSingle();
      if (ws) {
        await db.from('residents').update({ pending: { web: code } }).eq('chat_id', chat);
        if (r.phone) return verified(chat, r.phone);  // бұрын растаған — бірден сайтқа рұқсат
      }
    }
    if (r.phone) return send(chat, T.start + siteLine(), MENU);
    await send(chat, T.start + siteLine());
    return send(chat, T.need_phone, PHONE_KB);
  }
  if (msg.contact) {
    // Тек өз нөмірі: контакттың user_id жіберушімен сәйкес болуы керек
    if (msg.contact.user_id !== msg.from?.id) return send(chat, T.not_own, PHONE_KB);
    return verified(chat, '+' + String(msg.contact.phone_number).replace(/^\+/, ''));
  }
  if (text === T.m_help || cmd === '/help') return send(chat, T.help + siteLine(), MENU);
  if (!r.phone) {
    if (text || msg.photo) await db.from('residents').update({ pending: { msg } }).eq('chat_id', chat);  // растағаннан кейін өңдейміз
    return send(chat, T.need_phone, PHONE_KB);
  }
  if (text === T.m_new || cmd === '/new') {
    await db.from('residents').update({ await_id: null, pending: null }).eq('chat_id', chat);  // жаңа шағым — алдыңғы сұраққа / пікірге жауап емес
    return send(chat, T.new, MENU);
  }
  if (text === T.m_my || cmd === '/my') return send(chat, await myList(chat), MENU);
  if (r.pending?.fb && text && !text.startsWith('/')) {  // «Жоқ, шешілмеді» соңғы себебі
    await db.from('feedback').update({ comment: text.slice(0, 500) }).eq('id', r.pending.fb).eq('chat_id', chat);
    await db.from('residents').update({ pending: null }).eq('chat_id', chat);
    return send(chat, both(FB_T.saved), MENU);
  }

  const last = await lastComplaint(chat);
  if (msg.location) {
    const loc = { lat: msg.location.latitude, lon: msg.location.longitude };
    if (!last || r.pending_loc) {  // шағымнан бұрын жіберілген орын — келесі шағымға
      await db.from('residents').update({ pending_loc: loc }).eq('chat_id', chat);
      return send(chat, both(T.loc_wait));
    }
    await db.from('complaints').update(loc).eq('num', last.num);
    return send(chat, both(T.loc));
  }
  if (msg.photo && !text) {
    if (!last) return send(chat, both(T.first));
    const ph = await savePhoto(last.code, (last.photos?.length ?? 0) + 1, await photoBytes(msg));
    if (ph) await db.from('complaints').update({ photos: [...(last.photos ?? []), ph] }).eq('num', last.num);
    return send(chat, both(T.photo));
  }
  if (!text) return;
  if (await overLimit(chat)) return send(chat, both(T.limit));

  let c;
  if (r.await_id) {  // нақтылау сұрағына жауап — сол шағымға қосамыз
    const { data } = await db.from('complaints').select('*').eq('num', r.await_id).single();
    const { data: upd } = await db.from('complaints').update({ text: `${data.text}\nОтвет жителя: ${text}` }).eq('num', data.num).select().single();
    c = upd;
  } else {
    const loc = r.pending_loc ?? {};
    const { data } = await db.from('complaints').insert({ channel: 'Telegram', chat_id: chat, phone: r.phone, name, text, lat: loc.lat ?? null, lon: loc.lon ?? null }).select().single();
    if (r.pending_loc) await db.from('residents').update({ pending_loc: null }).eq('chat_id', chat);
    c = data;
  }
  if (msg.photo) {
    const ph = await savePhoto(c.code, (c.photos?.length ?? 0) + 1, await photoBytes(msg));
    if (ph) await db.from('complaints').update({ photos: [...(c.photos ?? []), ph] }).eq('num', c.num);
  }
  const p = await analyzeComplaint(c);
  if (p.need_clarify) return send(chat, p.question || both(T.first));
  const fill = (s: string, problem: string) => s.replace('{id}', c.code).replace('{addr}', `${p.street} ${p.house}`).replace('{problem}', problem);
  return send(chat, `${fill(T.ok.kk, PROBLEM_KK[p.problem] ?? p.problem)}\n\n${fill(T.ok.ru, p.problem)}`);
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (!tgToken()) return new Response('TELEGRAM_BOT_TOKEN жоқ (Edge Functions → Secrets)', { status: 500 });
  // Бір рет: вебхукты және мәзірді тіркеу (кез келген адам шақырса да зиянсыз — бот өзіне қайта тіркеледі)
  if (url.searchParams.get('setup') === '1') {
    const hook = `${Deno.env.get('SUPABASE_URL')}/functions/v1/tg`;
    const ok = await tg('setWebhook', { url: hook, secret_token: await webhookSecret(), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
    await tg('setMyCommands', { commands: [
      { command: 'start', description: 'Бастау / Начать' }, { command: 'new', description: 'Шағым жазу / Новая жалоба' },
      { command: 'my', description: 'Шағымдарым / Мои жалобы' }, { command: 'help', description: 'Көмек / Помощь' }] });
    await tg('setChatMenuButton', { menu_button: { type: 'commands' } });
    const info = await tg('getWebhookInfo');
    return new Response(JSON.stringify({ webhook: ok, bot: await getBotName(), url: info?.url, last_error: info?.last_error_message ?? '' }), { headers: { 'Content-Type': 'application/json' } });
  }
  if (req.headers.get('x-telegram-bot-api-secret-token') !== await webhookSecret()) return new Response('forbidden', { status: 403 });
  try {
    const upd = await req.json();
    if (upd.message) await handle(upd.message);
    else if (upd.callback_query) await (String(upd.callback_query.data ?? '').startsWith('f:') ? onFeedback : onCallback)(upd.callback_query);
  } catch (e) {
    console.error('tg handle', e);
  }
  return new Response('ok');  // Telegram қайта жібермесін — әрқашан 200
});
