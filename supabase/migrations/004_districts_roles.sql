-- Аудандар диспетчерлерге, «Жұмысқа алу», ОСИ, әкімдік рөлі (тек оқу) — 2026-12-15

-- 1. Рөл және аудандар
alter table public.dispatchers add column role text not null default 'dispatcher' check (role in ('dispatcher','akimat'));
alter table public.dispatchers add column districts text[] not null default '{}';

-- Жазу құқығы — тек диспетчерде (әкімдік жаза алмайды)
create or replace function public.is_dispatcher() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.dispatchers d where d.user_id = (select auth.uid()) and d.role = 'dispatcher');
$$;
-- Кез келген қызметкер (диспетчер не әкімдік) — статистиканы оқу үшін
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.dispatchers d where d.user_id = (select auth.uid()));
$$;
revoke execute on function public.is_staff() from anon, public;
grant execute on function public.is_staff() to authenticated;

-- Әр адам өз жазбасын көреді (әкімдік өз рөлін білу үшін)
create policy "қызметкер өзін көреді" on public.dispatchers for select to authenticated using (user_id = (select auth.uid()));
-- Диспетчер ауданды кез келген диспетчерге бекіте алады (тек districts бағаны)
create policy "диспетчер аудан бекітеді" on public.dispatchers for update to authenticated
  using ((select public.is_dispatcher())) with check ((select public.is_dispatcher()));
revoke update on public.dispatchers from authenticated;
grant update (districts) on public.dispatchers to authenticated;
alter publication supabase_realtime add table public.dispatchers;

-- ДЕМО бастапқы бөлу
update public.dispatchers set districts = '{Орталық}' where name = 'Диспетчер-1';
update public.dispatchers set districts = '{Нұрсая}' where name = 'Диспетчер-2';
update public.dispatchers set districts = '{Авангард}' where name = 'Диспетчер-3';

-- 2. «Жұмысқа алдым / Босаттым»
alter table public.incident_actions drop constraint incident_actions_action_check;
alter table public.incident_actions add constraint incident_actions_action_check
  check (action in ('confirm','unconfirm','send','accept','done','take','release'));
drop policy "диспетчер растайды" on public.incident_actions;
create policy "диспетчер растайды" on public.incident_actions for insert to authenticated
  with check ((select public.is_dispatcher()) and by_user = (select auth.uid()) and action in ('confirm','unconfirm','take','release'));

-- 3. ОСИ — КСК-мен бір кестеде; жеке үйге ереже (from = to) ауданның жалпы ережесінен басым
alter table public.ksk add column kind text not null default 'КСК' check (kind in ('КСК','ОСИ'));
insert into public.ksk (id, name, district, kind, rules) values
  ('O1', 'ОСИ Демо «Абая 21»', 'Орталық', 'ОСИ', '[{"street":"абая","from":21,"to":21}]'),
  ('O2', 'ОСИ Демо «Курмангазы 101»', 'Нұрсая', 'ОСИ', '[{"street":"курмангазы","from":101,"to":101}]'),
  ('O3', 'ОСИ Демо «Баймуханова 40»', 'Авангард', 'ОСИ', '[{"street":"баймуханова","from":40,"to":40}]');

-- 4. Әкімдік дашборды: тек есептеуге керек бағандар (телефон, мәтін, chat_id жоқ)
create or replace function public.akimat_data(since timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then raise exception 'forbidden'; end if;
  return jsonb_build_object(
    'complaints', coalesce((select jsonb_agg(jsonb_build_object('num', c.num, 'at', c.created_at, 'key', c.p->>'key', 'channel', c.channel))
      from public.complaints c where c.created_at >= since and c.p->>'key' is not null and c.p->>'key' <> ''), '[]'),
    'actions', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'key', a.key, 'action', a.action, 'ksk', a.ksk_id, 'role', a.role, 'at', a.created_at) order by a.id)
      from public.incident_actions a where a.created_at >= since - interval '2 days'), '[]'),
    'feedback', coalesce((select jsonb_agg(jsonb_build_object('key', f.key, 'done', f.done_id, 'ok', f.ok, 'at', f.created_at))
      from public.feedback f where f.created_at >= since), '[]'),
    'ksk', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'district', k.district, 'kind', k.kind, 'rules', k.rules)) from public.ksk k), '[]')
  );
end $$;
revoke execute on function public.akimat_data(timestamptz) from anon, public;
grant execute on function public.akimat_data(timestamptz) to authenticated;
