-- Profile, referrals, image orders (4 methods, private files) and custom scene viewer.

create or replace function public.garden_profile(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_refs int;
  v_used int;
  v_orders int;
  v_ready int;
  v_pending int;
  v_unread int;
  v_refs_json jsonb;
  v_orders_json jsonb;
  v_notifs jsonb;
begin
  u := g_require_user(p_token);
  select count(*)::int into v_refs from referrals where referrer_id = u.id;
  select count(*)::int into v_used from image_orders where user_id = u.id;
  select count(*)::int into v_orders from image_orders where user_id = u.id;
  select count(*)::int into v_ready from image_orders where user_id = u.id and status = 'ready';
  select count(*)::int into v_pending from image_orders where user_id = u.id and status in ('pending','processing');
  select count(*)::int into v_unread from notifications where user_id = u.id and read_at is null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'created_at', r.created_at, 'username', us.username, 'referred_id', us.id,
    'order_status', (select o.status from image_orders o where o.referral_id = r.id limit 1),
    'order_id', (select o.id from image_orders o where o.referral_id = r.id limit 1)
  ) order by r.id desc), '[]'::jsonb) into v_refs_json
  from referrals r join users us on us.id = r.referred_id
  where r.referrer_id = u.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id, 'title', o.title, 'note', o.note, 'method', o.method, 'status', o.status,
    'admin_note', o.admin_note, 'created_at', o.created_at, 'accepted_at', o.accepted_at,
    'due_at', o.due_at, 'ready_at', o.ready_at, 'updated_at', o.updated_at,
    'referral_id', o.referral_id, 'has_source', true, 'has_result', (o.result_file is not null),
    'source_url', '/api/orders/' || o.id || '/file?kind=source',
    'result_url', case when o.result_file is not null then '/api/orders/' || o.id || '/file?kind=result' else null end
  ) order by o.id desc), '[]'::jsonb) into v_orders_json
  from image_orders o where o.user_id = u.id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', n.id, 'type', n.type, 'title', n.title, 'body', n.body, 'link', n.link,
    'read_at', n.read_at, 'created_at', n.created_at
  ) order by n.id desc), '[]'::jsonb) into v_notifs
  from (select * from notifications where user_id = u.id order by id desc limit 100) n;

  return jsonb_build_object(
    'now', g_now(),
    'user', g_public_user(u),
    'stats', jsonb_build_object(
      'referrals', v_refs,
      'referralsSuccess', v_refs,
      'creditsAvailable', greatest(0, v_refs - v_used),
      'creditsUsed', v_used,
      'orders', v_orders,
      'ordersReady', v_ready,
      'ordersPending', v_pending,
      'ratings', (select count(*)::int from ratings where user_id = u.id),
      'saved', (select count(*)::int from saved where user_id = u.id),
      'comments', (select count(*)::int from comments where user_id = u.id),
      'proposals', (select count(*)::int from name_proposals where user_id = u.id)
    ),
    'referrals', v_refs_json,
    'referralLink', '/index.html?ref=' || u.ref_code,
    'orders', v_orders_json,
    'notifications', v_notifs,
    'unread', v_unread
  );
end $$;

create or replace function public.garden_update_profile(
  p_token text,
  p_display_name text default null,
  p_bio text default null,
  p_avatar text default null,
  p_new_pass text default null,
  p_current_pass text default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_dn text;
  v_bio text;
  v_av text;
  v_pass text;
  v_img jsonb;
  v_fresh public.users;
begin
  u := g_require_user(p_token);
  v_dn := coalesce(u.display_name, '');
  if p_display_name is not null then v_dn := g_clean(p_display_name, 40); end if;
  v_bio := coalesce(u.bio, '');
  if p_bio is not null then v_bio := g_clean(p_bio, 300); end if;
  v_av := coalesce(u.avatar, '');
  if p_avatar is not null then
    if p_avatar = '' then
      v_av := '';
    else
      v_img := g_decode_dataurl(p_avatar, (512 * 1024)::int);
      v_av := 'data:' || (v_img ->> 'mime') || ';base64,' || (v_img ->> 'b64');
    end if;
  end if;
  if p_new_pass is not null and p_new_pass <> '' then
    if not g_verify_pass(coalesce(p_current_pass, ''), u.pass_hash) then
      perform g_fail('403', 'Joriy parol xato.');
    end if;
    v_pass := g_v_password(p_new_pass);
  end if;

  update users set display_name = v_dn, bio = v_bio, avatar = v_av where id = u.id;
  if v_pass is not null then
    update users set pass_hash = g_hash_pass(v_pass) where id = u.id;
    delete from sessions where user_id = u.id and token_hash <> g_token_hash(p_token);
  end if;
  select * into v_fresh from users where id = u.id;
  return jsonb_build_object('ok', true, 'user', g_public_user(v_fresh));
end $$;

create or replace function public.garden_notifications_read(
  p_token text,
  p_id bigint default null,
  p_all boolean default false
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_now bigint := g_now();
  v_unread int;
begin
  u := g_require_user(p_token);
  if coalesce(p_all, false) then
    update notifications set read_at = v_now where user_id = u.id and read_at is null;
  elsif p_id is not null then
    update notifications set read_at = v_now where id = p_id and user_id = u.id;
  end if;
  select count(*)::int into v_unread from notifications where user_id = u.id and read_at is null;
  return jsonb_build_object('unread', v_unread);
end $$;

-- ---------- image orders ----------
create or replace function public.garden_create_order(
  p_token text,
  p_title text,
  p_note text,
  p_method text,
  p_image text
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_title text;
  v_note text;
  v_method text;
  v_img jsonb;
  v_ref_id bigint;
  v_oid bigint;
  v_now bigint := g_now();
  a record;
begin
  u := g_require_user(p_token);
  v_title := g_clean(p_title, 80);
  if char_length(v_title) < 2 then
    perform g_fail('400', 'Buyurtma nomi 2–80 belgidan iborat bo‘lsin.');
  end if;
  v_note := g_clean(p_note, 500);
  if p_method is null or p_method not in ('particles','classic','ascii','3d') then
    perform g_fail('400', '4 ta usuldan birini tanlang.');
  end if;
  v_method := p_method;
  v_img := g_decode_dataurl(p_image, (8 * 1024 * 1024)::int);

  perform pg_advisory_xact_lock(hashtext('garden_order_user:' || u.id)::bigint);
  select r.id into v_ref_id from referrals r
  where r.referrer_id = u.id
    and not exists (select 1 from image_orders o where o.referral_id = r.id)
  order by r.id asc limit 1;
  if v_ref_id is null then
    perform g_fail('403', 'Rasm buyurtma qilish imkoniyati yo‘q. Do‘stingizni referal havolangiz orqali taklif qiling.');
  end if;

  insert into image_orders(user_id, referral_id, title, note, method, source_file, source_mime, status, created_at, updated_at)
  values (u.id, v_ref_id, v_title, v_note, v_method, 'source', v_img ->> 'mime', 'pending', v_now, v_now)
  returning id into v_oid;
  insert into order_files(order_id, kind, mime, data)
  values (v_oid, 'source', v_img ->> 'mime', decode(v_img ->> 'b64', 'base64'));

  for a in select id from users where role = 'admin' loop
    perform g_notify(a.id, 'order_new', 'Yangi rasm buyurtmasi',
      '@' || u.username || ': "' || v_title || '" (' || v_method || ')', '/admin.html#orders');
  end loop;
  return jsonb_build_object('ok', true, 'orderId', v_oid);
end $$;

create or replace function public.garden_order_file(p_token text, p_order_id bigint, p_kind text default 'source') returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  o image_orders;
  f order_files;
  v_kind text;
begin
  u := g_require_user(p_token);
  select * into o from image_orders where id = p_order_id;
  if not found then perform g_fail('404', 'Buyurtma topilmadi.'); end if;
  if o.user_id <> u.id and u.role <> 'admin' then
    perform g_fail('403', 'Bu faylga ruxsat yo‘q.');
  end if;
  v_kind := case when p_kind = 'result' then 'result' else 'source' end;
  if v_kind = 'result' and o.result_file is null then perform g_fail('404', 'Fayl topilmadi.'); end if;
  select * into f from order_files where order_id = o.id and kind = v_kind;
  if not found then perform g_fail('404', 'Fayl topilmadi.'); end if;
  return jsonb_build_object('mime', f.mime, 'dataUrl', 'data:' || f.mime || ';base64,' || encode(f.data, 'base64'));
end $$;

-- ---------- published custom scene ----------
create or replace function public.garden_scene(p_id text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c custom_scenes;
  fimage scene_files;
  fthumb scene_files;
  v_name text;
begin
  select * into c from custom_scenes where id = p_id;
  if not found then perform g_fail('404', 'Sahna topilmadi.'); end if;
  select * into fimage from scene_files where scene_id = c.id and kind = 'image';
  select * into fthumb from scene_files where scene_id = c.id and kind = 'thumb';
  v_name := coalesce(g_current_name('custom:' || c.id), c.name);
  return jsonb_build_object('scene', jsonb_build_object(
    'id', c.id,
    'name', v_name,
    'date', c.date,
    'hue', c.hue,
    'gain', c.gain,
    'edgeSoft', c.edge_soft,
    'seed', c.seed,
    'created', c.created_at,
    'imageUrl', case when fimage.data is not null then 'data:' || fimage.mime || ';base64,' || encode(fimage.data, 'base64') else null end,
    'thumbUrl', case when fthumb.data is not null then 'data:' || fthumb.mime || ';base64,' || encode(fthumb.data, 'base64') else null end
  ));
end $$;
