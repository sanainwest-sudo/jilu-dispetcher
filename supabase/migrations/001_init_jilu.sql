-- Жылу диспетчері: шағымдар, тұрғындар (Telegram ↔ телефон), сайт сессиялары
-- Supabase-те apply_migration арқылы қолданылған (2026-12-15, жоба jilu-dispetcher)
create table public.dispatchers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text,
  created_at timestamptz not null default now()
);

create table public.residents (
  chat_id bigint primary key,
  phone text,
  name text,
  lang text default 'ru',
  await_id bigint,            -- нақтылау сұрағы қойылған шағым
  pending jsonb,              -- нөмір расталғанға дейінгі хабар / сайт коды
  pending_loc jsonb,          -- шағымнан бұрын жіберілген орын
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.web_sessions (
  code text primary key,
  chat_id bigint references public.residents(chat_id),
  phone text,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.complaints (
  num bigint generated always as identity primary key,
  channel text not null check (channel in ('Telegram','Сайт')),
  code text generated always as ((case when channel = 'Telegram' then 'TG-' else 'WEB-' end) || lpad(num::text, 2, '0')) stored,
  chat_id bigint references public.residents(chat_id),
  phone text,
  name text,
  text text not null check (length(text) <= 3000),
  p jsonb,                    -- ЖИ талдауы
  lat double precision,
  lon double precision,
  photos jsonb not null default '[]',
  status text not null default 'new' check (status in ('new','confirmed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index complaints_chat_idx on public.complaints(chat_id, created_at desc);

create or replace function public.touch_updated() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
create trigger complaints_touch before update on public.complaints for each row execute function public.touch_updated();

create or replace function public.is_dispatcher() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.dispatchers d where d.user_id = (select auth.uid()));
$$;
revoke execute on function public.is_dispatcher() from anon, public;
grant execute on function public.is_dispatcher() to authenticated;

alter table public.dispatchers enable row level security;
alter table public.residents enable row level security;
alter table public.web_sessions enable row level security;
alter table public.complaints enable row level security;

-- Анонимге ешнәрсе жоқ. Тұрғындар мен сайт сессиялары — тек серверлік функциялар.
create policy "диспетчер өзін көреді" on public.dispatchers for select to authenticated using (user_id = (select auth.uid()));
create policy "диспетчер шағымдарды көреді" on public.complaints for select to authenticated using ((select public.is_dispatcher()));
create policy "диспетчер күйді өзгертеді" on public.complaints for update to authenticated using ((select public.is_dispatcher())) with check ((select public.is_dispatcher()));

revoke all on public.residents, public.web_sessions from anon, authenticated;
revoke insert, delete on public.complaints from anon, authenticated;
revoke all on public.complaints from anon;

insert into storage.buckets (id, name, public) values ('photos', 'photos', false) on conflict do nothing;
create policy "диспетчер фотоларды көреді" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (select public.is_dispatcher()));

alter publication supabase_realtime add table public.complaints;

-- Диспетчер аккаунты бөлек жасалады (құпия сөз — private-data/, git-ке кірмейді).
