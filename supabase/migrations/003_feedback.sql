-- Тұрғынның пікірі: «Орындалды» басылған соң мәселе шешілді ме (бот не сайт арқылы)
create table public.feedback (
  id bigint generated always as identity primary key,
  num bigint references public.complaints(num) on delete cascade,  -- тұрғынның шағымы
  key text not null,                                                -- инцидент кілті (көше|үй|тепло/течь)
  done_id bigint,                                                   -- қай «done» әрекетіне жауап
  ok boolean,                                                       -- null = сұрақ жіберілді, жауап жоқ
  comment text check (char_length(comment) <= 500),
  channel text not null default 'Telegram',
  chat_id bigint,
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create unique index feedback_num_done on public.feedback (num, done_id);
create index feedback_key on public.feedback (key);

alter table public.feedback enable row level security;
-- Диспетчер тек оқиды; жазатын — тек функциялар (secret кілт)
create policy "диспетчер пікірлерді көреді" on public.feedback for select to authenticated using ((select public.is_dispatcher()));
revoke all on public.feedback from anon;
revoke insert, update, delete on public.feedback from authenticated;

alter publication supabase_realtime add table public.feedback;
