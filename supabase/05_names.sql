-- Rename voting: proposals, one vote per user per round, 24h auto-finish, admin tie-break.

create or replace function public.garden_propose_name(p_token text, p_obj_key text, p_name text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_key text;
  v_name text;
  v_now bigint;
  v_cur text;
  v_ms bigint;
  v_round_id bigint;
  v_pid bigint;
  r rename_rounds;
begin
  u := g_require_user(p_token);
  v_key := g_v_objkey(p_obj_key);
  v_name := g_v_objname(p_name);
  perform g_ensure_object(v_key);
  perform g_finalize_due_rounds();
  perform pg_advisory_xact_lock(hashtext('garden_obj:' || v_key)::bigint);
  v_now := g_now();

  v_cur := g_current_name(v_key);
  if v_cur is not null and lower(v_cur) = lower(v_name) then
    perform g_fail('400', 'Bu nom allaqachon amalda.');
  end if;

  select * into r from rename_rounds where obj_key = v_key and status = 'open' order by id desc limit 1;
  if found and r.ends_at <= v_now then
    perform g_finalize_round(r.id);
    r := null;
  end if;
  if exists (select 1 from rename_rounds where obj_key = v_key and status = 'tied') then
    perform g_fail('409', 'Ovozlar teng. Admin g‘olibni tanlashini kuting.');
  end if;

  if r.id is null then
    v_ms := g_cfg('round_ms', 86400000);
    insert into rename_rounds(obj_key, started_at, ends_at, status)
    values (v_key, v_now, v_now + v_ms, 'open') returning id into v_round_id;
  else
    v_round_id := r.id;
  end if;

  if exists (select 1 from name_proposals where round_id = v_round_id and lower(name) = lower(v_name)) then
    perform g_fail('409', 'Bu nom allaqachon taklif qilingan.');
  end if;

  insert into name_proposals(round_id, obj_key, user_id, name, created_at)
  values (v_round_id, v_key, u.id, v_name, v_now) returning id into v_pid;

  perform g_notify(u.id, 'name_proposal', 'Nom taklifingiz qabul qilindi',
    '"' || v_name || '" taklifi ovoz berishga qo‘yildi. Ovoz berish 24 soat davom etadi.',
    g_obj_link(v_key));
  return jsonb_build_object('ok', true, 'proposalId', v_pid, 'roundId', v_round_id);
end $$;

create or replace function public.garden_vote_name(p_token text, p_proposal_id bigint) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  p name_proposals;
  r rename_rounds;
  v_now bigint;
begin
  u := g_require_user(p_token);
  if p_proposal_id is null or p_proposal_id <= 0 then
    perform g_fail('400', 'Taklif topilmadi.');
  end if;
  perform g_finalize_due_rounds();
  v_now := g_now();

  select * into p from name_proposals where id = p_proposal_id;
  if not found then perform g_fail('404', 'Taklif topilmadi.'); end if;
  select * into r from rename_rounds where id = p.round_id;
  if not found then perform g_fail('404', 'Taklif topilmadi.'); end if;
  if r.status <> 'open' then perform g_fail('409', 'Bu obyekt uchun ovoz berish yakunlangan.'); end if;
  if r.ends_at <= v_now then perform g_fail('409', 'Ovoz berish muddati tugagan.'); end if;
  if exists (select 1 from name_votes where round_id = r.id and user_id = u.id) then
    perform g_fail('409', 'Siz bu obyekt uchun allaqachon ovoz bergansiz. Har bir foydalanuvchi faqat bir marta ovoz beradi.');
  end if;
  begin
    insert into name_votes(round_id, user_id, proposal_id, created_at) values (r.id, u.id, p.id, v_now);
  exception when unique_violation then
    perform g_fail('409', 'Siz bu obyekt uchun allaqachon ovoz bergansiz. Har bir foydalanuvchi faqat bir marta ovoz beradi.');
  end;
  return jsonb_build_object('ok', true, 'proposalId', p.id, 'roundId', r.id);
end $$;

create or replace function public.garden_name_history(p_obj_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare k text;
begin
  k := g_v_objkey(p_obj_key);
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'obj_key', h.obj_key, 'old_name', h.old_name, 'new_name', h.new_name,
      'proposal_id', h.proposal_id, 'created_at', h.created_at, 'decided_by_name', h.decided_by_name
    ) order by h.id desc), '[]'::jsonb)
    from (
      select h.*, (select us.username from users us where us.id = h.decided_by) as decided_by_name
      from name_history h where h.obj_key = k order by h.id desc limit 50
    ) h
  );
end $$;

create or replace function public.garden_admin_resolve(p_token text, p_round_id bigint, p_proposal_id bigint) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  r rename_rounds;
begin
  a := g_require_admin(p_token);
  select * into r from rename_rounds where id = p_round_id for update;
  if not found then perform g_fail('404', 'Ovoz berish topilmadi.'); end if;
  if r.status <> 'tied' then perform g_fail('409', 'Bu ovoz berish tenglik holatida emas.'); end if;
  perform g_finalize_round(p_round_id, a.id, p_proposal_id, false);
  perform g_audit(a.id, 'resolve_tie', 'round:' || p_round_id, jsonb_build_object('proposalId', p_proposal_id));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garden_admin_set_name(p_token text, p_obj_key text, p_name text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  v_key text;
  v_name text;
  v_old text;
  v_now bigint := g_now();
begin
  a := g_require_admin(p_token);
  v_key := g_v_objkey(p_obj_key);
  v_name := g_v_objname(p_name);
  perform g_ensure_object(v_key);
  v_old := g_current_name(v_key);
  insert into scene_names(obj_key, name, updated_at, updated_by)
  values (v_key, v_name, v_now, a.id)
  on conflict (obj_key) do update
    set name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  if left(v_key, 7) = 'custom:' then
    update custom_scenes set name = v_name where id = substr(v_key, 8);
  end if;
  insert into name_history(obj_key, old_name, new_name, proposal_id, decided_by, created_at)
  values (v_key, v_old, v_name, null, a.id, v_now);
  perform g_audit(a.id, 'set_name', v_key, jsonb_build_object('from', v_old, 'to', v_name));
  return jsonb_build_object('ok', true);
end $$;
