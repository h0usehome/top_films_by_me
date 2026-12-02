-- Apply after multiuser.sql, recommendations.sql and film-share.sql.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';

create table public.personal_collections (
    id uuid primary key default gen_random_uuid(),
    owner_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
    name text not null check (name = btrim(name) and char_length(name) between 1 and 80
        and lower(name) <> lower('Хочу посмотреть')),
    description text not null default '' check (char_length(description) <= 500),
    unique (id, owner_id)
);
create unique index personal_collections_owner_name
    on public.personal_collections (owner_id, lower(name));

-- Existing lists remain public and their URL continues to use the original name.
alter table public.lists add column if not exists description text not null default '' check (char_length(description) <= 500);
alter table public.lists add column if not exists manual_order bigint[] not null default '{}';

create function public.check_personal_collection_name()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
    if exists (select 1 from public.lists where owner_id = new.owner_id and lower(btrim(name)) = lower(new.name))
        or exists (select 1 from public.collection c where c.owner_id = new.owner_id
            and lower(new.name) = any(regexp_split_to_array(lower(coalesce(c.customlists, '')), '\s*,\s*'))) then
        raise unique_violation using message = 'Collection name already exists';
    end if;
    return new;
end;
$$;
create trigger check_personal_collection_name before insert or update of name, owner_id on public.personal_collections
    for each row execute function public.check_personal_collection_name();

create function public.edit_legacy_collection(old_name text, new_name text, new_description text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare account uuid := auth.uid();
begin
    if account is null or new_name is null or new_name <> btrim(new_name) or new_name = '' or strpos(new_name, ',') <> 0
        or lower(new_name) = lower('Хочу посмотреть')
        or char_length(new_name) > 80 or char_length(new_description) > 500 then
        raise exception 'Invalid collection';
    end if;
    if old_name is distinct from new_name then
        if exists (select 1 from public.personal_collections where owner_id = account and lower(name) = lower(new_name))
            or exists (select 1 from public.lists where owner_id = account and name <> old_name and lower(name) = lower(new_name)) then
            raise unique_violation using message = 'Collection name already exists';
        end if;
        perform public.rename_list(old_name, new_name);
    end if;
    insert into public.lists (owner_id, name, description) values (account, new_name, new_description)
        on conflict (owner_id, name) do update set description = excluded.description;
    return true;
end;
$$;

create function public.order_legacy_collection(list_name text, film_ids bigint[])
returns boolean language plpgsql security invoker set search_path = '' as $$
declare account uuid := auth.uid();
begin
    if account is null or list_name = 'Хочу посмотреть' then raise exception 'Invalid collection'; end if;
    if cardinality(film_ids) <> (select count(distinct id) from unnest(film_ids) work(id))
        or exists (select 1 from unnest(film_ids) work(id) where not exists
        (select 1 from public.collection c where c.id = work.id and c.owner_id = account
            and list_name = any(regexp_split_to_array(coalesce(c.customlists, ''), '\s*,\s*')))) then
        raise exception 'Invalid film';
    end if;
    insert into public.lists (owner_id, name, manual_order) values (account, list_name, film_ids)
        on conflict (owner_id, name) do update set manual_order = excluded.manual_order;
    return true;
end;
$$;

revoke all on function public.order_legacy_collection(text, bigint[]) from public, anon, authenticated;
grant execute on function public.order_legacy_collection(text, bigint[]) to authenticated;

alter table public.collection add column personal_only boolean not null default false;
alter table public.collection add constraint collection_id_owner_unique unique (id, owner_id);
create policy "Personal-only collection rows" on public.collection as restrictive
    for select to anon, authenticated
    using (not personal_only or owner_id = (select auth.uid()));
grant select (personal_only) on public.collection to authenticated;

create table public.personal_collection_entries (
    collection_id uuid not null,
    film_id bigint not null,
    owner_id uuid not null default auth.uid(),
    position integer not null default 0,
    added_at timestamptz not null default now(),
    primary key (collection_id, film_id),
    foreign key (collection_id, owner_id) references public.personal_collections(id, owner_id) on delete cascade,
    foreign key (film_id, owner_id) references public.collection(id, owner_id) on delete cascade
);
create index personal_collection_entries_film_owner on public.personal_collection_entries (film_id, owner_id);

alter table public.personal_collections enable row level security;
alter table public.personal_collection_entries enable row level security;
revoke all on public.personal_collections, public.personal_collection_entries from public, anon, authenticated;
grant select, insert, update, delete on public.personal_collections, public.personal_collection_entries to authenticated;
create policy "Owner manages personal collections" on public.personal_collections for all to authenticated
    using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "Owner manages personal collection entries" on public.personal_collection_entries for all to authenticated
    using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

-- Events that make an entry part of the regular collection preserve its public URL.
create function public.promote_collection_entry()
returns trigger language plpgsql set search_path = '' as $$
begin
    if new.personal_only and (new.rating is not null or coalesce(btrim(new.customlists), '') <> '') then
        new.personal_only := false;
    end if;
    return new;
end;
$$;
create trigger promote_collection_entry before insert or update of rating, customlists on public.collection
    for each row execute function public.promote_collection_entry();

-- Both catalog actions and collection membership use the same transaction lock for an entry.
create function public.ensure_catalog_entry(entry jsonb, personal boolean)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
    account uuid := auth.uid();
    provider_type text := entry->>'tmdb_type';
    provider_id bigint := (entry->>'tmdb_id')::bigint;
    film_id bigint;
begin
    if account is null or provider_id is null or provider_id < 1
        or provider_type is null or provider_type not in ('movie', 'tv') then
        raise exception 'Invalid catalog entry';
    end if;

    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
        account::text || ':' || provider_type || ':' || provider_id::text, 0));
    select c.id into film_id from public.collection c where c.owner_id = account
        and c.tmdb_id = provider_id
        and coalesce(c.tmdb_type, case when c.type = 'series' then 'tv' else 'movie' end) = provider_type
        order by c.id limit 1;
    if film_id is not null then return film_id; end if;

    insert into public.collection (owner_id, type, title, poster, year, genres, description, trailer,
        tmdb_id, tmdb_type, customlists, review, rewatch, personal_only)
    values (account, entry->>'type', entry->>'title', entry->>'poster', (entry->>'year')::integer,
        entry->>'genres', entry->>'description', entry->>'trailer', provider_id, provider_type, '', '', false, personal)
    returning id into film_id;
    return film_id;
end;
$$;

create function public.save_catalog_entry(entry jsonb, new_rating integer, watched_later boolean, new_review text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
    film_id bigint;
    data jsonb;
begin
    if new_rating is not null and new_rating not between 1 and 10 then raise exception 'Invalid rating'; end if;
    film_id := public.ensure_catalog_entry(entry, false);
    update public.collection c set rating = coalesce(new_rating, c.rating),
        customlists = case
            when new_rating is not null then array_to_string(array_remove(regexp_split_to_array(coalesce(c.customlists, ''), '\s*,\s*'), 'Хочу посмотреть'), ', ')
            when watched_later and not ('Хочу посмотреть' = any(regexp_split_to_array(coalesce(c.customlists, ''), '\s*,\s*')))
                then concat_ws(', ', nullif(c.customlists, ''), 'Хочу посмотреть')
            else c.customlists end
        where c.id = film_id and c.owner_id = auth.uid();

    if new_review is not null then
        update public.collection set review = new_review where id = film_id and owner_id = auth.uid();
    end if;
    select to_jsonb(c) into data from public.my_collection(film_id) c;
    return data - 'owner_id';
end;
$$;

create function public.save_collection_selection(
    existing_film bigint, entry jsonb, include_ids uuid[], exclude_ids uuid[],
    draft_lists jsonb, include_legacy text[], exclude_legacy text[]
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
    account uuid := auth.uid();
    target_film bigint := existing_film;
    draft jsonb;
    list_id uuid;
    current_lists text[];
    legacy_name text;
    data jsonb;
begin
    if account is null then raise exception 'Sign in required'; end if;
    if target_film is null then
        target_film := public.ensure_catalog_entry(entry, true);
    end if;

    select regexp_split_to_array(coalesce(c.customlists, ''), '\s*,\s*')
        into current_lists from public.collection c
        where c.id = target_film and c.owner_id = account for update;
    if not found then raise exception 'Film not found'; end if;

    for draft in select value from jsonb_array_elements(draft_lists) loop
        list_id := (draft->>'id')::uuid;
        insert into public.personal_collections (id, name) values (list_id, draft->>'name')
            on conflict (id) do nothing;
        if not exists (select 1 from public.personal_collections where id = list_id and owner_id = account) then
            raise exception 'Collection not found';
        end if;
        include_ids := array_append(include_ids, list_id);
    end loop;

    delete from public.personal_collection_entries
        where film_id = target_film and owner_id = account and collection_id = any(exclude_ids);
    for list_id in select distinct unnest(include_ids) order by 1 loop
        perform 1 from public.personal_collections where id = list_id and owner_id = account for update;
        if not found then raise exception 'Collection not found'; end if;
        insert into public.personal_collection_entries (collection_id, film_id, position)
            select list_id, target_film, coalesce(max(position), 0) + 1
            from public.personal_collection_entries where collection_id = list_id
            on conflict do nothing;
    end loop;

    if cardinality(include_legacy) > 0 or cardinality(exclude_legacy) > 0 then
        foreach legacy_name in array exclude_legacy loop
            if legacy_name <> 'Хочу посмотреть' then current_lists := array_remove(current_lists, legacy_name); end if;
        end loop;
        foreach legacy_name in array include_legacy loop
            if legacy_name = 'Хочу посмотреть' or strpos(legacy_name, ',') <> 0
                or not exists (select 1 from public.lists where owner_id = account and name = legacy_name)
                and not exists (select 1 from public.collection c where c.owner_id = account
                    and legacy_name = any(regexp_split_to_array(coalesce(c.customlists, ''), '\s*,\s*'))) then
                raise exception 'Invalid legacy collection';
            end if;
            if not (legacy_name = any(current_lists)) then current_lists := array_append(current_lists, legacy_name); end if;
        end loop;
        update public.collection set customlists = array_to_string(array_remove(current_lists, ''), ', ')
            where id = target_film and owner_id = account;
    end if;
    select to_jsonb(c) into data from public.my_collection(target_film) c;
    return data - 'owner_id';
end;
$$;

create function public.order_personal_collection(list_id uuid, film_ids bigint[])
returns void language plpgsql security invoker set search_path = '' as $$
begin
    perform 1 from public.personal_collections where id = list_id and owner_id = auth.uid() for update;
    if not found then raise exception 'Collection not found'; end if;
    if cardinality(film_ids) <> (select count(*) from public.personal_collection_entries where collection_id = list_id)
        or cardinality(film_ids) <> (select count(distinct id) from unnest(film_ids) as x(id))
        or exists (select 1 from public.personal_collection_entries where collection_id = list_id and not (film_id = any(film_ids))) then
        raise exception 'Collection contents changed';
    end if;
    update public.personal_collection_entries e set position = work.position
        from unnest(film_ids) with ordinality as work(film_id, position)
        where e.collection_id = list_id and e.film_id = work.film_id;
end;
$$;

create table public.recommendation_settings (
    owner_id uuid primary key default auth.uid() references public.profiles(id) on delete cascade,
    hide_watched boolean not null default true,
    hide_watchlist boolean not null default true,
    trend_period text not null default 'week' check (trend_period in ('day', 'week'))
);
alter table public.recommendation_settings enable row level security;
revoke all on public.recommendation_settings from public, anon, authenticated;
grant select, insert, update on public.recommendation_settings to authenticated;
create policy "Owner manages recommendation settings" on public.recommendation_settings for all to authenticated
    using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));

create function public.save_recommendation_settings(hide_watched boolean, hide_watchlist boolean, trend_period text)
returns boolean language sql security invoker set search_path = '' as $$
    insert into public.recommendation_settings (owner_id, hide_watched, hide_watchlist, trend_period)
    values (auth.uid(), $1, $2, $3)
    on conflict (owner_id) do update set hide_watched = excluded.hide_watched,
        hide_watchlist = excluded.hide_watchlist, trend_period = excluded.trend_period
    returning true;
$$;

revoke all on function public.save_recommendation_settings(boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.save_recommendation_settings(boolean, boolean, text) to authenticated;

revoke all on function public.check_personal_collection_name(), public.edit_legacy_collection(text, text, text)
    from public, anon, authenticated;
grant execute on function public.edit_legacy_collection(text, text, text) to authenticated;

revoke all on function public.promote_collection_entry() from public, anon, authenticated;
revoke all on function public.ensure_catalog_entry(jsonb, boolean),
    public.save_catalog_entry(jsonb, integer, boolean, text),
    public.save_collection_selection(bigint, jsonb, uuid[], uuid[], jsonb, text[], text[]),
    public.order_personal_collection(uuid, bigint[]) from public, anon, authenticated;
grant execute on function public.ensure_catalog_entry(jsonb, boolean),
    public.save_catalog_entry(jsonb, integer, boolean, text),
    public.save_collection_selection(bigint, jsonb, uuid[], uuid[], jsonb, text[], text[]),
    public.order_personal_collection(uuid, bigint[]) to authenticated;

notify pgrst, 'reload schema';
commit;
