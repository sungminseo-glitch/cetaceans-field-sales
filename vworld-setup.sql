begin;
create table if not exists public.fs_map_settings (
  id boolean primary key default true check (id),
  browser_key text not null check (length(browser_key) between 12 and 100)
);
alter table public.fs_map_settings enable row level security;
revoke all on public.fs_map_settings from public, anon, authenticated;
grant select on public.fs_map_settings to authenticated;
drop policy if exists fs_map_settings_read on public.fs_map_settings;
create policy fs_map_settings_read on public.fs_map_settings for select to authenticated
  using ((select public.fs_is_member()));

create or replace function public.fs_set_map_browser_key(new_key text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not coalesce(public.fs_is_admin(),false) then
    raise exception 'admin_only' using errcode='42501';
  end if;
  if new_key is null or trim(new_key) !~ '^[A-Za-z0-9-]{12,100}$' then
    raise exception 'invalid_key';
  end if;
  insert into public.fs_map_settings(id,browser_key) values(true,trim(new_key))
    on conflict(id) do update set browser_key=excluded.browser_key;
end;
$$;
revoke all on function public.fs_set_map_browser_key(text) from public, anon;
grant execute on function public.fs_set_map_browser_key(text) to authenticated;
commit;
