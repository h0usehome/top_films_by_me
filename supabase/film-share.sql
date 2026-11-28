begin;

-- Rest API: общие поля коллекции остаются доступны, отзыв читает только автор.
revoke select on table public.collection from public, anon, authenticated;
revoke select (review) on table public.collection from public, anon, authenticated;
do $$
declare visible_columns text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into visible_columns
  from pg_catalog.pg_attribute
  where attrelid = 'public.collection'::regclass
    and attnum > 0 and not attisdropped and attname <> 'review';
  execute format('grant select (%s) on table public.collection to anon, authenticated', visible_columns);
end;
$$;

create or replace function public.my_collection(film_id bigint default null)
returns setof public.collection
language sql stable security definer set search_path = '' as $$
  select c.* from public.collection c
  where c.owner_id = (select auth.uid()) and (film_id is null or c.id = film_id);
$$;

revoke all on function public.my_collection(bigint) from public, anon, authenticated;
grant execute on function public.my_collection(bigint) to authenticated;

-- Один счётчик на аккаунт, общий для всех экземпляров Edge Function.
create table if not exists public.telegram_share_limits (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  window_start timestamptz not null,
  requests integer not null
);

alter table public.telegram_share_limits enable row level security;
revoke all on table public.telegram_share_limits from public, anon, authenticated;

create or replace function public.claim_telegram_share(account_id uuid)
returns boolean language sql security definer set search_path = '' as $$
  with claimed as (
    insert into public.telegram_share_limits as limits (profile_id, window_start, requests)
    values (account_id, statement_timestamp(), 1)
    on conflict (profile_id) do update
    set window_start = case
          when limits.window_start <= statement_timestamp() - interval '1 minute' then statement_timestamp()
          else limits.window_start
        end,
        requests = case
          when limits.window_start <= statement_timestamp() - interval '1 minute' then 1
          else limits.requests + 1
        end
    where limits.requests < 10 or limits.window_start <= statement_timestamp() - interval '1 minute'
    returning 1
  )
  select exists (select 1 from claimed);
$$;

revoke all on function public.claim_telegram_share(uuid) from public, anon, authenticated;
grant execute on function public.claim_telegram_share(uuid) to service_role;

commit;
