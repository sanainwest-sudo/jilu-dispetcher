-- КСК/сантехникке жіберу + көп диспетчер (2026-12-15)
-- КСК — ДЕМО (ойдан шығарылған атаулар «КСК Демо-…»), нақты ұйымдар емес.
create table public.ksk (
  id text primary key,
  name text not null,
  district text not null,
  rules jsonb not null default '[]',   -- [{"street":"сатпаева","from":1,"to":30}] — көше кілті + үй аралығы
  chair_phone text, plumber_phone text, -- толтырылса — ботта нөмір сәйкес болуы керек
  chair_chat bigint, plumber_chat bigint,
  chair_invite text not null unique default substr(md5(gen_random_uuid()::text), 1, 10),
  plumber_invite text not null unique default substr(md5(gen_random_uuid()::text), 1, 10),
  created_at timestamptz not null default now()
);

-- Инцидент бойынша барлық әрекет: растау, жіберу, қабылдау, орындау (бүкіл диспетчерлерге ортақ)
create table public.incident_actions (
  id bigint generated always as identity primary key,
  key text not null,                    -- көше|үй|тепло/течь
  title text,
  action text not null check (action in ('confirm','unconfirm','send','accept','done')),
  ksk_id text references public.ksk(id),
  role text check (role in ('chair','plumber')),
  by_user uuid references auth.users(id),
  by_name text,
  note text check (length(note) <= 500),
  created_at timestamptz not null default now()
);
create index incident_actions_key_idx on public.incident_actions(key, created_at);

alter table public.ksk enable row level security;
alter table public.incident_actions enable row level security;

-- Диспетчерлер бір-бірінің атын көреді (карточкада «кім жіберді»)
drop policy "диспетчер өзін көреді" on public.dispatchers;
create policy "диспетчерлер бір-бірін көреді" on public.dispatchers for select to authenticated using ((select public.is_dispatcher()));

create policy "диспетчер КСК-ны көреді" on public.ksk for select to authenticated using ((select public.is_dispatcher()));
create policy "диспетчер әрекеттерді көреді" on public.incident_actions for select to authenticated using ((select public.is_dispatcher()));
-- Растауды диспетчер өзі жазады (тек өз атынан); жіберу/қабылдау — серверлік функциялар
create policy "диспетчер растайды" on public.incident_actions for insert to authenticated
  with check ((select public.is_dispatcher()) and by_user = (select auth.uid()) and action in ('confirm','unconfirm'));

revoke all on public.ksk from anon;
revoke update, delete on public.ksk from authenticated;
revoke all on public.incident_actions from anon;
revoke update, delete on public.incident_actions from authenticated;

alter publication supabase_realtime add table public.incident_actions;

insert into public.ksk (id, name, district, rules) values
  ('K1', 'КСК Демо-Орталық-1', 'Орталық', '[{"street":"сатпаева","from":1,"to":30}]'),
  ('K2', 'КСК Демо-Орталық-2', 'Орталық', '[{"street":"сатпаева","from":31,"to":999},{"street":"азаттык","from":1,"to":999}]'),
  ('K3', 'КСК Демо-Орталық-3', 'Орталық', '[{"street":"абая","from":1,"to":999}]'),
  ('K4', 'КСК Демо-Нұрсая-1', 'Нұрсая', '[{"street":"нурсая","from":1,"to":999}]'),
  ('K5', 'КСК Демо-Нұрсая-2', 'Нұрсая', '[{"street":"маденова","from":1,"to":999}]'),
  ('K6', 'КСК Демо-Нұрсая-3', 'Нұрсая', '[{"street":"курмангазы","from":1,"to":999}]'),
  ('K7', 'КСК Демо-Авангард-1', 'Авангард', '[{"street":"баймуханова","from":1,"to":999}]'),
  ('K8', 'КСК Демо-Авангард-2', 'Авангард', '[{"street":"наубетов","from":1,"to":999}]'),
  ('K9', 'КСК Демо-Авангард-3', 'Авангард', '[{"street":"исатая","from":1,"to":999},{"street":"махамбета","from":1,"to":999}]');
