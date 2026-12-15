-- 100-ден бастап нөмір қиылмасын (TG-100 → TG-10 болмасын)
alter table public.complaints drop column code;
alter table public.complaints add column code text generated always as
  ((case when channel = 'Telegram' then 'TG-' else 'WEB-' end) || case when num < 10 then '0' else '' end || num::text) stored;
