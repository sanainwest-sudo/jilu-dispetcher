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

async function verified(chat: number, phone: string) {
  const r = await resident(chat);
  await db.from('residents').update({ phone, verified_at: new Date().toISOString(), pending: null }).eq('chat_id', chat);
  const pend = r?.pending ?? {};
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
    await db.from('residents').update({ await_id: null }).eq('chat_id', chat);  // жаңа шағым — алдыңғы сұраққа жауап емес
    return send(chat, T.new, MENU);
  }
  if (text === T.m_my || cmd === '/my') return send(chat, await myList(chat), MENU);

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
    const ok = await tg('setWebhook', { url: hook, secret_token: await webhookSecret(), allowed_updates: ['message'], drop_pending_updates: true });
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
  } catch (e) {
    console.error('tg handle', e);
  }
  return new Response('ok');  // Telegram қайта жібермесін — әрқашан 200
});
