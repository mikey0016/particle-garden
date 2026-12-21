-- Admin panel RPCs: overview, users/roles, ratings, orders, scenes, broadcast, backup.

create or replace function public.garden_admin_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_adm public.users;
  v_now bigint;
begin
  v_adm := g_require_admin(p_token);
  perform g_finalize_due_rounds();
  v_now := g_now();
  return jsonb_build_object(
    'now', v_now,
    'stats', jsonb_build_object(
      'users', (select count(*)::int from users),
      'admins', (select count(*)::int from users where role = 'admin'),
      'ratings', (select count(*)::int from ratings),
      'comments', (select count(*)::int from comments),
      'referrals', (select count(*)::int from referrals),
      'orders', (select count(*)::int from image_orders),
      'ordersPending', (select count(*)::int from image_orders where status = 'pending'),
      'ordersProcessing', (select count(*)::int from image_orders where status = 'processing'),
      'ordersReady', (select count(*)::int from image_orders where status = 'ready'),
      'ordersRejected', (select count(*)::int from image_orders where status = 'rejected'),
      'proposals', (select count(*)::int from name_proposals),
      'votes', (select count(*)::int from name_votes),
      'scenes', (select count(*)::int from custom_scenes),
      'openRounds', (select count(*)::int from rename_rounds where status = 'open'),
      'tiedRounds', (select count(*)::int from rename_rounds where status = 'tied')
    ),
    'users', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', u.id, 'username', u.username, 'role', u.role, 'display_name', u.display_name, 'created_at', u.created_at,
        'referrals', (select count(*)::int from referrals r where r.referrer_id = u.id),
        'orders', (select count(*)::int from image_orders o where o.user_id = u.id),
        'ratings', (select count(*)::int from ratings rt where rt.user_id = u.id),
        'comments', (select count(*)::int from comments c where c.user_id = u.id)
      ) order by u.id asc), '[]'::jsonb)
      from users u
    ),
    'ratings', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'scene', r.scene, 'count', r.cnt, 'avg', r.av,
        's1', r.s1, 's2', r.s2, 's3', r.s3, 's4', r.s4, 's5', r.s5
      ) order by r.cnt desc), '[]'::jsonb)
      from (
        select scene, count(*)::int as cnt, avg(stars) as av,
          count(*) filter (where stars = 1)::int as s1,
          count(*) filter (where stars = 2)::int as s2,
          count(*) filter (where stars = 3)::int as s3,
          count(*) filter (where stars = 4)::int as s4,
          count(*) filter (where stars = 5)::int as s5
        from ratings group by scene
      ) r
    ),
    'ratingRows', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', r.user_id, 'username', r.username, 'scene', r.scene, 'stars', r.stars, 'updated_at', r.updated_at
      ) order by r.updated_at desc), '[]'::jsonb)
      from (
        select rt.user_id, us.username, rt.scene, rt.stars, rt.updated_at
        from ratings rt join users us on us.id = rt.user_id
        order by rt.updated_at desc limit 300
      ) r
    ),
    'orders', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', o.id, 'user_id', o.user_id, 'username', o.username, 'title', o.title, 'note', o.note,
        'method', o.method, 'status', o.status, 'admin_note', o.admin_note,
        'created_at', o.created_at, 'accepted_at', o.accepted_at, 'due_at', o.due_at,
        'ready_at', o.ready_at, 'updated_at', o.updated_at, 'referral_id', o.referral_id,
        'has_result', (o.result_file is not null),
        'source_url', '/api/orders/' || o.id || '/file?kind=source',
        'result_url', case when o.result_file is not null then '/api/orders/' || o.id || '/file?kind=result' else null end
      ) order by o.id desc), '[]'::jsonb)
      from (
        select o.*, us.username from image_orders o join users us on us.id = o.user_id
        order by o.id desc limit 300
      ) o
    ),
    'referrals', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'created_at', r.created_at, 'referrer', r.referrer, 'referred', r.referred,
        'referrer_id', r.referrer_id, 'referred_id', r.referred_id,
        'order_status', r.order_status, 'order_id', r.order_id
      ) order by r.id desc), '[]'::jsonb)
      from (
        select r.id, r.created_at, u1.username as referrer, u2.username as referred,
          u1.id as referrer_id, u2.id as referred_id,
          (select o.status from image_orders o where o.referral_id = r.id limit 1) as order_status,
          (select o.id from image_orders o where o.referral_id = r.id limit 1) as order_id
        from referrals r join users u1 on u1.id = r.referrer_id join users u2 on u2.id = r.referred_id
        order by r.id desc limit 300
      ) r
    ),
    'names', (
      select coalesce(jsonb_agg(jsonb_build_object('obj_key', n.obj_key, 'name', n.name, 'updated_at', n.updated_at) order by n.obj_key), '[]'::jsonb)
      from scene_names n
    ),
    'history', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id, 'obj_key', h.obj_key, 'old_name', h.old_name, 'new_name', h.new_name,
        'proposal_id', h.proposal_id, 'created_at', h.created_at, 'decided_by_name', h.decided_by_name
      ) order by h.id desc), '[]'::jsonb)
      from (
        select h.*, (select us.username from users us where us.id = h.decided_by) as decided_by_name
        from name_history h order by h.id desc limit 100
      ) h
    ),
    'rounds', g_rounds(null, true),
    'customScenes', g_custom_scenes(),
    'audit', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'action', a.action, 'target', a.target, 'details', a.details,
        'created_at', a.created_at, 'actor', a.actor
      ) order by a.id desc), '[]'::jsonb)
      from (
        select al.id, al.action, al.target, al.details, al.created_at,
          (select us.username from users us where us.id = al.actor_id) as actor
        from audit_log al order by al.id desc limit 150
      ) a
    ),
    'notifications', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', n.id, 'user_id', n.user_id, 'username', n.username, 'type', n.type, 'title', n.title,
        'body', n.body, 'link', n.link, 'read_at', n.read_at, 'created_at', n.created_at
      ) order by n.id desc), '[]'::jsonb)
      from (
        select n.*, us.username from notifications n join users us on us.id = n.user_id
        order by n.id desc limit 100
      ) n
    )
  );
end $$;

create or replace function public.garden_admin_update_order(
  p_token text,
  p_order_id bigint,
  p_action text,
  p_note text default null,
  p_image text default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  o image_orders;
  v_now bigint := g_now();
  v_due_ms bigint;
  v_note text;
  v_img jsonb;
begin
  a := g_require_admin(p_token);
  select * into o from image_orders where id = p_order_id for update;
  if not found then perform g_fail('404', 'Buyurtma topilmadi.'); end if;
  v_due_ms := g_cfg('order_due_ms', 21600000);
  v_note := coalesce(o.admin_note, '');
  if p_note is not null then v_note := g_clean(p_note, 500); end if;

  if p_action = 'processing' then
    if o.status = 'ready' then perform g_fail('409', 'Buyurtma allaqachon tayyor.'); end if;
    update image_orders set status = 'processing',
      accepted_at = coalesce(accepted_at, v_now),
      due_at = coalesce(due_at, v_now + v_due_ms),
      admin_note = v_note, updated_at = v_now
    where id = o.id;
    perform g_notify(o.user_id, 'order_accepted', 'Rasm buyurtmangiz qabul qilindi',
      '"' || o.title || '" buyurtmasi ishga olindi. Rasm 6 soat ichida tayyor bo‘ladi.', '/profile#orders');
  elsif p_action = 'ready' then
    v_img := g_decode_dataurl(p_image, (8 * 1024 * 1024)::int);
    update image_orders set status = 'ready', result_file = 'result', result_mime = v_img ->> 'mime',
      admin_note = v_note,
      accepted_at = coalesce(accepted_at, v_now),
      due_at = coalesce(due_at, v_now + v_due_ms),
      ready_at = v_now, updated_at = v_now
    where id = o.id;
    insert into order_files(order_id, kind, mime, data)
    values (o.id, 'result', v_img ->> 'mime', decode(v_img ->> 'b64', 'base64'))
    on conflict (order_id, kind) do update set mime = excluded.mime, data = excluded.data;
    perform g_notify(o.user_id, 'order_ready', 'Rasmingiz tayyor!',
      '"' || o.title || '" buyurtmasi tayyor. Ko‘rish va yuklab olish uchun oching.', '/profile#orders');
  elsif p_action = 'rejected' then
    update image_orders set status = 'rejected', admin_note = v_note, updated_at = v_now where id = o.id;
    perform g_notify(o.user_id, 'order_rejected', 'Rasm buyurtmasi rad etildi',
      case when v_note <> '' then '"' || o.title || '": ' || v_note else '"' || o.title || '" buyurtmasi rad etildi.' end,
      '/profile#orders');
  else
    perform g_fail('400', 'Noto‘g‘ri amal.');
  end if;

  perform g_audit(a.id, 'order_' || p_action, 'order:' || o.id, jsonb_build_object('note', v_note));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garden_admin_publish_scene(
  p_token text,
  p_name text default null,
  p_date text default null,
  p_hue text default null,
  p_gain numeric default null,
  p_edge_soft numeric default null,
  p_seed numeric default null,
  p_image text default null,
  p_thumb text default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  v_id text;
  v_name text;
  v_date text;
  v_hue text;
  v_gain real;
  v_edge real;
  v_seed bigint;
  v_img jsonb;
  v_th jsonb;
  v_now bigint := g_now();
begin
  a := g_require_admin(p_token);
  v_name := g_clean(p_name, 60);
  if v_name = '' then v_name := 'Yangi sahna'; end if;
  v_img := g_decode_dataurl(p_image, (9 * 1024 * 1024)::int);
  v_th := g_decode_dataurl(p_thumb, (1.5 * 1024 * 1024)::int);
  v_id := 'c' || substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 12);
  if coalesce(p_date, '') ~ '^\d{4}-\d{2}-\d{2}$' then v_date := p_date;
  else v_date := to_char(now() at time zone 'utc', 'YYYY-MM-DD'); end if;
  if coalesce(p_hue, '') ~ '^#[0-9a-fA-F]{6}$' then v_hue := p_hue; else v_hue := '#ffb4c8'; end if;
  v_gain := least(2.6, greatest(1, coalesce(p_gain, 1.55)))::real;
  v_edge := least(2, greatest(0.3, coalesce(p_edge_soft, 1)))::real;
  v_seed := (abs(round(coalesce(p_seed, 77)))::bigint % 99999) + 100;

  insert into custom_scenes(id, name, date, hue, gain, edge_soft, seed, image_file, image_mime, thumb_file, created_at, created_by)
  values (v_id, v_name, v_date, v_hue, v_gain, v_edge, v_seed, 'stored', v_img ->> 'mime', 'stored', v_now, a.id);
  insert into scene_files(scene_id, kind, mime, data) values
    (v_id, 'image', v_img ->> 'mime', decode(v_img ->> 'b64', 'base64')),
    (v_id, 'thumb', v_th ->> 'mime', decode(v_th ->> 'b64', 'base64'));
  insert into scene_names(obj_key, name, updated_at, updated_by)
  values ('custom:' || v_id, v_name, v_now, a.id)
  on conflict (obj_key) do update
    set name = excluded.name, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  perform g_audit(a.id, 'publish_scene', v_id, jsonb_build_object('name', v_name));
  return jsonb_build_object('ok', true, 'id', v_id, 'name', v_name, 'date', v_date);
end $$;

create or replace function public.garden_admin_delete_scene(p_token text, p_id text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  c custom_scenes;
begin
  a := g_require_admin(p_token);
  select * into c from custom_scenes where id = p_id;
  if not found then perform g_fail('404', 'Sahna topilmadi.'); end if;
  delete from custom_scenes where id = p_id;
  delete from scene_names where obj_key = 'custom:' || p_id;
  perform g_audit(a.id, 'delete_scene', p_id, jsonb_build_object('name', c.name));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garden_admin_set_role(p_token text, p_user_id bigint, p_role text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  t public.users;
begin
  a := g_require_admin(p_token);
  if p_role is null or p_role not in ('user', 'admin') then perform g_fail('400', 'Noto‘g‘ri rol.'); end if;
  if p_user_id = a.id and p_role <> 'admin' then
    perform g_fail('400', 'O‘zingizdan admin huquqini olib tashlay olmaysiz.');
  end if;
  select * into t from users where id = p_user_id;
  if not found then perform g_fail('404', 'Foydalanuvchi topilmadi.'); end if;
  update users set role = p_role where id = p_user_id;
  perform g_audit(a.id, 'set_role', 'user:' || p_user_id, jsonb_build_object('username', t.username, 'role', p_role));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garden_admin_delete_rating(p_token text, p_user_id bigint, p_scene text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  s text;
  v_count int;
  v_avg numeric;
begin
  a := g_require_admin(p_token);
  s := g_v_scene(p_scene);
  delete from ratings where user_id = p_user_id and scene = s;
  if not found then perform g_fail('404', 'Baho topilmadi.'); end if;
  perform g_audit(a.id, 'delete_rating', 'user:' || p_user_id, jsonb_build_object('scene', s));
  select count(*)::int, coalesce(avg(stars), 0) into v_count, v_avg from ratings where scene = s;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.garden_admin_broadcast(
  p_token text,
  p_title text,
  p_body text default '',
  p_link text default ''
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
  t text;
  b text;
  l text;
  u record;
  sent int := 0;
begin
  a := g_require_admin(p_token);
  t := g_clean(p_title, 80);
  b := g_clean(p_body, 300);
  if char_length(t) < 2 then perform g_fail('400', 'Xabar sarlavhasi 2–80 belgidan iborat bo‘lsin.'); end if;
  l := case when left(coalesce(p_link, ''), 1) = '/' then left(p_link, 120) else '' end;
  for u in select id from users loop
    perform g_notify(u.id, 'admin', t, b, l);
    sent := sent + 1;
  end loop;
  perform g_audit(a.id, 'broadcast', 'all', jsonb_build_object('title', t));
  return jsonb_build_object('ok', true, 'sent', sent);
end $$;

create or replace function public.garden_admin_backup(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  a public.users;
begin
  a := g_require_admin(p_token);
  perform g_audit(a.id, 'backup', 'database', '{}'::jsonb);
  return jsonb_build_object(
    'generated_at', g_now(),
    'users', (select coalesce(jsonb_agg(to_jsonb(u) - 'pass_hash' order by u.id), '[]'::jsonb) from users u),
    'ratings', (select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from ratings r),
    'saved', (select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from saved s),
    'comments', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]'::jsonb) from comments c),
    'scene_names', (select coalesce(jsonb_agg(to_jsonb(n)), '[]'::jsonb) from scene_names n),
    'rename_rounds', (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb) from rename_rounds r),
    'name_proposals', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb) from name_proposals p),
    'name_votes', (select coalesce(jsonb_agg(to_jsonb(v)), '[]'::jsonb) from name_votes v),
    'name_history', (select coalesce(jsonb_agg(to_jsonb(h) order by h.id), '[]'::jsonb) from name_history h),
    'referrals', (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb) from referrals r),
    'image_orders', (select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]'::jsonb) from image_orders o),
    'notifications', (select coalesce(jsonb_agg(to_jsonb(n) order by n.id), '[]'::jsonb) from notifications n),
    'custom_scenes', (select coalesce(jsonb_agg(to_jsonb(s) order by s.created_at), '[]'::jsonb) from custom_scenes s),
    'audit_log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id), '[]'::jsonb) from audit_log l)
  );
end $$;
