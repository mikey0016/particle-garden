-- Auth, global state and rename rounds.

create or replace function public.g_current_name(p_obj_key text) returns text
language plpgsql stable security definer set search_path = public, extensions as $$
declare v text;
begin
  select name into v from scene_names where obj_key = p_obj_key;
  if v is not null then return v; end if;
  if left(p_obj_key, 7) = 'custom:' then
    select name into v from custom_scenes where id = substr(p_obj_key, 8);
    return v;
  end if;
  return null;
end $$;

create or replace function public.g_obj_link(p_obj_key text) returns text
language sql immutable as $$
  select case when left(p_obj_key, 8) = 'builtin:'
    then '/index.html#particles/' || substr(p_obj_key, 9)
    else '/index.html#custom/' || substr(p_obj_key, 8) end
$$;

create or replace function public.g_ensure_object(p_obj_key text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if left(p_obj_key, 8) = 'builtin:' then
    if g_current_name(p_obj_key) is null then perform g_fail('404', 'Obyekt topilmadi.'); end if;
  else
    if not exists (select 1 from custom_scenes where id = substr(p_obj_key, 8))
       and g_current_name(p_obj_key) is null then
      perform g_fail('404', 'Obyekt topilmadi.');
    end if;
  end if;
end $$;

create or replace function public.g_rounds(p_user_id bigint, p_all boolean) returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(x.j order by x.id desc), '[]'::jsonb)
  from (
    select r.id, jsonb_build_object(
      'id', r.id,
      'obj_key', r.obj_key,
      'started_at', r.started_at,
      'ends_at', r.ends_at,
      'status', r.status,
      'winner_proposal_id', r.winner_proposal_id,
      'resolved_by', r.resolved_by,
      'closed_at', r.closed_at,
      'my_vote', (select v.proposal_id from name_votes v where v.round_id = r.id and v.user_id = p_user_id),
      'proposals', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', p.id, 'round_id', p.round_id, 'user_id', p.user_id, 'name', p.name,
          'created_at', p.created_at, 'username', p.username, 'votes', p.votes
        ) order by p.votes desc, p.id asc), '[]'::jsonb)
        from (
          select pr.id, pr.round_id, pr.user_id, pr.name, pr.created_at, us.username,
                 (select count(*)::int from name_votes v2 where v2.proposal_id = pr.id) as votes
          from name_proposals pr join users us on us.id = pr.user_id
          where pr.round_id = r.id
        ) p
      )
    ) as j
    from rename_rounds r
    where p_all or r.status in ('open','tied') or (r.status = 'closed' and r.closed_at > g_now() - 86400000)
    order by r.id desc
    limit case when p_all then 200 else null end
  ) x
$$;

create or replace function public.g_custom_scenes() returns jsonb
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'name', s.name,
    'date', s.date,
    'hue', s.hue,
    'gain', s.gain,
    'edge_soft', s.edge_soft,
    'seed', s.seed,
    'created', s.created_at,
    'thumb', coalesce('data:' || f.mime || ';base64,' || encode(f.data, 'base64'), '')
  ) order by s.date desc, s.created_at desc), '[]'::jsonb)
  from custom_scenes s
  left join scene_files f on f.scene_id = s.id and f.kind = 'thumb'
$$;

-- ---------- rename round lifecycle ----------
create or replace function public.g_finalize_round(
  p_round_id bigint,
  p_actor bigint default null,
  p_force_winner bigint default null,
  p_cancel boolean default false
) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  r rename_rounds;
  v_now bigint := g_now();
  v_top int;
  v_leaders int;
  v_win_id bigint;
  v_win_user bigint;
  v_win_name text;
  v_old text;
  v_ids bigint[];
  v_uid bigint;
  v_names text;
begin
  select * into r from rename_rounds where id = p_round_id for update;
  if not found or r.status = 'closed' then return; end if;

  select coalesce(array_agg(distinct uid), '{}') into v_ids from (
    select user_id as uid from name_proposals where round_id = p_round_id
    union
    select user_id from name_votes where round_id = p_round_id
  ) t;

  if p_force_winner is not null then
    select p.id, p.user_id, p.name into v_win_id, v_win_user, v_win_name
    from name_proposals p where p.round_id = p_round_id and p.id = p_force_winner;
    if not found then
      perform g_fail('400', 'Tanlangan taklif bu ovoz berishga tegishli emas.');
    end if;
  elsif not p_cancel then
    select max(c) into v_top from (
      select count(*)::int as c from name_proposals p join name_votes v on v.proposal_id = p.id
      where p.round_id = p_round_id group by p.id
    ) t;
    if v_top is not null and v_top > 0 then
      select count(*) into v_leaders from (
        select p.id from name_proposals p join name_votes v on v.proposal_id = p.id
        where p.round_id = p_round_id group by p.id having count(*) = v_top
      ) l;
      if v_leaders > 1 then
        update rename_rounds set status = 'tied' where id = p_round_id;
        select string_agg('"' || p.name || '"', ' va ' order by p.id) into v_names
        from (
          select p.id, p.name from name_proposals p join name_votes v on v.proposal_id = p.id
          where p.round_id = p_round_id group by p.id having count(*) = v_top
        ) p;
        foreach v_uid in array v_ids loop
          perform g_notify(v_uid, 'name_tie', 'Ovozlar teng — g‘olib admin tomonidan tanlanadi',
            '"' || coalesce(g_current_name(r.obj_key), r.obj_key) || '" obyekti uchun ' || v_names || ' teng ovoz oldi.',
            g_obj_link(r.obj_key));
        end loop;
        return;
      end if;
      select p.id, p.user_id, p.name into v_win_id, v_win_user, v_win_name
      from name_proposals p join name_votes v on v.proposal_id = p.id
      where p.round_id = p_round_id group by p.id
      order by count(*) desc, p.id asc limit 1;
    end if;
  end if;

  v_old := g_current_name(r.obj_key);
  if v_win_id is not null then
    insert into scene_names(obj_key, name, updated_at, updated_by)
    values (r.obj_key, v_win_name, v_now, p_actor)
    on conflict (obj_key) do update
      set name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
    if left(r.obj_key, 7) = 'custom:' then
      update custom_scenes set name = v_win_name where id = substr(r.obj_key, 8);
    end if;
    insert into name_history(obj_key, old_name, new_name, proposal_id, decided_by, created_at)
    values (r.obj_key, v_old, v_win_name, v_win_id, p_actor, v_now);
    update rename_rounds
      set status = 'closed', winner_proposal_id = v_win_id, resolved_by = p_actor, closed_at = v_now
      where id = p_round_id;
    foreach v_uid in array v_ids loop
      perform g_notify(v_uid, 'name_set',
        case when v_uid = v_win_user then 'Taklifingiz g‘olib bo‘ldi!' else 'Yangi nom o‘rnatildi' end,
        '"' || coalesce(v_old, '—') || '" nomi "' || v_win_name || '" ga o‘zgartirildi.',
        g_obj_link(r.obj_key));
    end loop;
  else
    update rename_rounds set status = 'closed', closed_at = v_now where id = p_round_id;
    foreach v_uid in array v_ids loop
      perform g_notify(v_uid, 'name_vote_end', 'Ovoz berish yakunlandi',
        'Ovoz berish yakunlandi, nom o‘zgartirilmadi.', g_obj_link(r.obj_key));
    end loop;
  end if;
end $$;

create or replace function public.g_finalize_due_rounds() returns int
language plpgsql security definer set search_path = public, extensions as $$
declare r record; n int := 0; v_now bigint := g_now();
begin
  for r in select id from rename_rounds where status = 'open' and ends_at <= v_now order by id for update skip locked loop
    perform g_finalize_round(r.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- global state ----------
create or replace function public.garden_state(p_token text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  res jsonb;
  v_uid bigint;
  v_unread int;
begin
  perform g_finalize_due_rounds();
  if p_token is not null and p_token <> '' then
    select * into u from g_user_by_token(p_token);
  end if;
  v_uid := u.id;
  res := jsonb_build_object(
    'now', g_now(),
    'ratings', (
      select coalesce(jsonb_agg(jsonb_build_object('scene', scene, 'count', cnt, 'avg', av)), '[]'::jsonb)
      from (select scene, count(*)::int as cnt, avg(stars) as av from ratings group by scene) t
    ),
    'commentsCount', (
      select coalesce(jsonb_object_agg(scene, cnt), '{}'::jsonb)
      from (select scene, count(*)::int as cnt from comments group by scene) t
    ),
    'names', (select coalesce(jsonb_object_agg(obj_key, name), '{}'::jsonb) from scene_names),
    'rounds', g_rounds(v_uid, false),
    'customScenes', g_custom_scenes(),
    'me', null,
    'ratingMine', '{}'::jsonb,
    'saved', '[]'::jsonb,
    'notifications', '[]'::jsonb,
    'unread', 0
  );
  if v_uid is not null then
    select count(*)::int into v_unread from notifications where user_id = v_uid and read_at is null;
    res := res || jsonb_build_object(
      'me', g_public_user(u) || jsonb_build_object('unread', v_unread),
      'ratingMine', (select coalesce(jsonb_object_agg(scene, stars), '{}'::jsonb) from ratings where user_id = v_uid),
      'saved', (select coalesce(jsonb_agg(scene order by created_at desc), '[]'::jsonb) from saved where user_id = v_uid),
      'notifications', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', n.id, 'type', n.type, 'title', n.title, 'body', n.body, 'link', n.link,
          'read_at', n.read_at, 'created_at', n.created_at
        ) order by n.id desc), '[]'::jsonb)
        from (select * from notifications where user_id = v_uid order by id desc limit 50) n
      ),
      'unread', v_unread
    );
  end if;
  return res;
end $$;

-- ---------- auth RPC ----------
create or replace function public.garden_register(p_username text, p_pass text, p_ref text default '') returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_name text;
  v_pass text;
  v_ref text;
  v_ref_id bigint;
  v_ref_name text;
  v_now bigint := g_now();
  v_uid bigint;
  v_token text;
  u public.users;
begin
  v_name := g_v_username(p_username);
  v_pass := g_v_password(p_pass);
  v_ref := upper(left(btrim(coalesce(p_ref, '')), 32));
  if exists (select 1 from users where lower(username) = lower(v_name)) then
    perform g_fail('409', 'Bu login allaqachon band.');
  end if;
  insert into users(username, pass_hash, role, display_name, bio, avatar, ref_code, created_at)
  values (v_name, g_hash_pass(v_pass), 'user', '', '', '', g_new_ref_code(), v_now)
  returning id into v_uid;
  if v_ref <> '' then
    select id, username into v_ref_id, v_ref_name from users where ref_code = v_ref;
    if v_ref_id is not null and v_ref_id <> v_uid then
      insert into referrals(referrer_id, referred_id, created_at) values (v_ref_id, v_uid, v_now);
      perform g_notify(v_ref_id, 'referral', 'Yangi referal muvaffaqiyatli ro‘yxatdan o‘tdi',
        '@' || v_name || ' sizning havolangiz orqali qo‘shildi. Sizga 1 ta rasm buyurtma imkoniyati qo‘shildi.',
        '/profile#orders');
    end if;
  end if;
  v_token := g_create_session(v_uid);
  select * into u from users where id = v_uid;
  return jsonb_build_object('ok', true, 'token', v_token, 'name', u.username, 'user', g_public_user(u),
    'state', garden_state(v_token));
end $$;

create or replace function public.garden_login(p_username text, p_pass text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_name text;
  u public.users;
  v_token text;
begin
  v_name := btrim(coalesce(p_username, ''));
  if v_name = '' or coalesce(p_pass, '') = '' then
    perform g_fail('400', 'Login va parolni kiriting.');
  end if;
  select * into u from users where lower(username) = lower(v_name);
  if not found or not g_verify_pass(p_pass, u.pass_hash) then
    perform g_fail('401', 'Login yoki parol xato.');
  end if;
  v_token := g_create_session(u.id);
  return jsonb_build_object('ok', true, 'token', v_token, 'name', u.username, 'user', g_public_user(u),
    'state', garden_state(v_token));
end $$;

create or replace function public.garden_logout(p_token text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_token is not null and p_token <> '' then
    delete from sessions where token_hash = g_token_hash(p_token);
  end if;
  return jsonb_build_object('ok', true);
end $$;
