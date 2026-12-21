-- Seed 33 built-in names, realtime broadcast triggers and final grants.

insert into public.scene_names(obj_key, name, updated_at, updated_by)
select 'builtin:' || i, n, (extract(epoch from clock_timestamp()) * 1000)::bigint, null
from (values
  (1, 'Moviy mushuk'), (2, 'Daraxt va nur'), (3, 'Oy va liliya'), (4, 'Qizil raqs'), (5, 'Baliqlar va liliya'),
  (6, 'Olovli liliya'), (7, 'Marvarid gullar'), (8, 'Oy va gullar'), (9, 'Lolazor'), (10, 'Oq liliya'),
  (11, 'Bahor shoxlari'), (12, 'Ko‘k gullar'), (13, 'Pushti gullar'), (14, 'Moviy alanga'), (15, 'Gullar yomg‘iri'),
  (16, 'Binafsha liliya'), (17, 'Qirmizi liliya'), (18, 'Kumush gullar'), (19, 'Tong gullari'), (20, 'Atirgul va zirh'),
  (21, 'Yulduz gullari'), (22, 'Oq likoris'), (23, 'Pushti g‘unchalar'), (24, 'Qora ritsar'), (25, 'Qarg‘alar'),
  (26, 'Tojli ritsar'), (27, 'So‘nggi guldasta'), (28, 'Qizil dala'), (29, 'Blood Rose'), (30, 'Dead Knight'),
  (31, 'Lycoris'), (32, 'Passiflora'), (33, 'Sakura')
) as t(i, n)
on conflict (obj_key) do nothing;

-- Broadcast a lightweight event on the public realtime channel "garden".
-- Clients refresh their state (from the database) when an event arrives.
create or replace function public.g_live_trigger() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op), 'change', 'garden', false);
  exception when others then
    null;
  end;
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'users','ratings','saved','comments','scene_names','rename_rounds','name_proposals','name_votes',
    'name_history','referrals','image_orders','order_files','notifications','custom_scenes','scene_files','audit_log'
  ] loop
    execute format('drop trigger if exists trg_live_%1$s on public.%1$I', t);
    execute format('create trigger trg_live_%1$s after insert or update or delete on public.%1$I for each statement execute function public.g_live_trigger()', t);
  end loop;
end $$;

-- Lock down all function execution, then expose only the garden_* RPC API.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'garden\_%'
  loop
    execute format('grant execute on function %s to anon, authenticated', f.sig);
  end loop;
end $$;

grant usage on schema public to anon, authenticated;

-- Ask PostgREST to pick up new functions immediately.
notify pgrst, 'reload schema';
