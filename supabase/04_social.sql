-- Ratings, saved scenes, comments and legacy local-data import.

create or replace function public.garden_import_local(
  p_token text,
  p_ratings jsonb default '{}'::jsonb,
  p_saved jsonb default '[]'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  el record;
  v_s int;
  n int;
  imported_r int := 0;
  imported_s int := 0;
  v_now bigint := g_now();
begin
  u := g_require_user(p_token);
  if p_ratings is not null and jsonb_typeof(p_ratings) = 'object' then
    for el in select key, value from jsonb_each(p_ratings) loop
      if el.key ~ '^(?:(?:particles|classic|ascii|3d)/(?:[1-9]|[12][0-9]|3[0-3])|custom/[a-z0-9]{3,32})$'
         and jsonb_typeof(el.value) = 'number' then
        v_s := round((el.value #>> '{}')::numeric)::int;
        if v_s between 1 and 5 then
          insert into ratings(user_id, scene, stars, updated_at) values (u.id, el.key, v_s, v_now)
          on conflict (user_id, scene) do nothing;
          get diagnostics n = row_count;
          imported_r := imported_r + n;
        end if;
      end if;
    end loop;
  end if;
  if p_saved is not null and jsonb_typeof(p_saved) = 'array' then
    for el in select jsonb_array_elements_text(p_saved) as scene loop
      if el.scene ~ '^(?:(?:particles|classic|ascii|3d)/(?:[1-9]|[12][0-9]|3[0-3])|custom/[a-z0-9]{3,32})$' then
        insert into saved(user_id, scene, created_at) values (u.id, el.scene, v_now)
        on conflict (user_id, scene) do nothing;
        get diagnostics n = row_count;
        imported_s := imported_s + n;
      end if;
    end loop;
  end if;
  return jsonb_build_object('ok', true, 'importedRatings', imported_r, 'importedSaved', imported_s,
    'state', garden_state(p_token));
end $$;

create or replace function public.garden_rate(p_token text, p_scene text, p_stars numeric) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  s text;
  v_val int;
  v_count int;
  v_avg numeric;
begin
  u := g_require_user(p_token);
  s := g_v_scene(p_scene);
  if p_stars is null then perform g_fail('400', 'Baho 1 dan 5 gacha bo‘lsin.'); end if;
  v_val := round(p_stars)::int;
  if v_val < 1 or v_val > 5 then perform g_fail('400', 'Baho 1 dan 5 gacha bo‘lsin.'); end if;
  insert into ratings(user_id, scene, stars, updated_at) values (u.id, s, v_val, g_now())
  on conflict (user_id, scene) do update set stars = excluded.stars, updated_at = excluded.updated_at;
  select count(*)::int, avg(stars) into v_count, v_avg from ratings where scene = s;
  return jsonb_build_object('scene', s, 'count', v_count, 'avg', v_avg, 'mine', v_val);
end $$;

create or replace function public.garden_toggle_saved(p_token text, p_scene text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  s text;
  v_on boolean;
  v_list jsonb;
begin
  u := g_require_user(p_token);
  s := g_v_scene(p_scene);
  perform pg_advisory_xact_lock(hashtext('garden_saved:' || u.id || ':' || s)::bigint);
  if exists (select 1 from saved where user_id = u.id and scene = s) then
    delete from saved where user_id = u.id and scene = s;
    v_on := false;
  else
    insert into saved(user_id, scene, created_at) values (u.id, s, g_now());
    v_on := true;
  end if;
  select coalesce(jsonb_agg(scene order by created_at desc), '[]'::jsonb) into v_list
  from saved where user_id = u.id;
  return jsonb_build_object('scene', s, 'saved', v_on, 'list', v_list);
end $$;

create or replace function public.garden_comments(
  p_token text default null,
  p_scene text default 'global',
  p_before bigint default null
) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  v_scene text;
  v_uid bigint;
  v_admin boolean := false;
begin
  if p_token is not null and p_token <> '' then
    select * into u from g_peek_user(p_token);
  end if;
  if u.id is not null then v_uid := u.id; v_admin := (u.role = 'admin'); end if;
  if p_scene = 'global' then v_scene := 'global'; else v_scene := g_v_scene(p_scene); end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'scene', x.scene, 'name', x.name, 'body', x.body, 'created_at', x.created_at,
      'mine', (v_uid is not null and (x.user_id = v_uid or v_admin))
    ) order by x.id asc), '[]'::jsonb)
    from (
      select c.id, c.scene, c.user_id, c.body, c.created_at, us.username as name
      from comments c join users us on us.id = c.user_id
      where c.scene = v_scene and (coalesce(p_before, 0) <= 0 or c.id < p_before)
      order by c.id desc limit 60
    ) x
  );
end $$;

create or replace function public.garden_post_comment(p_token text, p_scene text, p_body text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  s text;
  v_text text;
  v_now bigint := g_now();
  v_id bigint;
begin
  u := g_require_user(p_token);
  if p_scene = 'global' then s := 'global'; else s := g_v_scene(p_scene); end if;
  v_text := g_clean(p_body, 800);
  if v_text = '' then perform g_fail('400', 'Xabar bo‘sh bo‘lmasin.'); end if;
  insert into comments(scene, user_id, body, created_at) values (s, u.id, v_text, v_now) returning id into v_id;
  return jsonb_build_object('id', v_id, 'scene', s, 'name', u.username, 'body', v_text,
    'created_at', v_now, 'mine', true);
end $$;

create or replace function public.garden_delete_comment(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  u public.users;
  c comments;
begin
  u := g_require_user(p_token);
  select * into c from comments where id = p_id;
  if not found then perform g_fail('404', 'Izoh topilmadi.'); end if;
  if c.user_id <> u.id and u.role <> 'admin' then
    perform g_fail('403', 'Bu izohni o‘chirish huquqingiz yo‘q.');
  end if;
  delete from comments where id = p_id;
  return jsonb_build_object('ok', true);
end $$;
