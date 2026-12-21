-- Internal helper functions. EXECUTE is revoked from anon in 08_realtime_grants.sql.

create or replace function public.g_now() returns bigint
language sql volatile as $$
  select (extract(epoch from clock_timestamp()) * 1000)::bigint
$$;

create or replace function public.g_fail(p_code text, p_msg text) returns void
language plpgsql as $$
begin
  raise exception using errcode = ('PT' || p_code), message = p_msg;
end $$;

create or replace function public.g_clean(p text, maxlen int) returns text
language sql immutable as $$
  select left(
    btrim(
      regexp_replace(
        regexp_replace(
          coalesce(p, ''),
          '[' || chr(1) || '-' || chr(8) || chr(11) || chr(12) || chr(13) || chr(14) || '-' || chr(31) || chr(127) || ']',
          '', 'g'
        ),
        '[ \t]+', ' ', 'g'
      )
    ),
    maxlen
  )
$$;

create or replace function public.g_v_username(p text) returns text
language plpgsql immutable as $$
declare u text := btrim(coalesce(p, ''));
begin
  if u !~ '^[a-zA-Z0-9_]{3,24}$' then
    perform g_fail('400', 'Login 3–24 belgidan iborat bo‘lsin (harflar, raqamlar, _).');
  end if;
  return u;
end $$;

create or replace function public.g_v_password(p text) returns text
language plpgsql immutable as $$
begin
  if p is null or char_length(p) < 8 or char_length(p) > 72 then
    perform g_fail('400', 'Parol 8–72 belgidan iborat bo‘lsin.');
  end if;
  return p;
end $$;

create or replace function public.g_v_scene(p text) returns text
language plpgsql immutable as $$
declare s text := coalesce(p, '');
begin
  if s !~ '^(?:(?:particles|classic|ascii|3d)/(?:[1-9]|[12][0-9]|3[0-3])|custom/[a-z0-9]{3,32})$' then
    perform g_fail('400', 'Noto‘g‘ri obyekt.');
  end if;
  return s;
end $$;

create or replace function public.g_v_objkey(p text) returns text
language plpgsql immutable as $$
declare k text := coalesce(p, '');
begin
  if k !~ '^(?:builtin:(?:[1-9]|[12][0-9]|3[0-3])|custom:[a-z0-9]{3,32})$' then
    perform g_fail('400', 'Noto‘g‘ri obyekt.');
  end if;
  return k;
end $$;

create or replace function public.g_v_objname(p text) returns text
language plpgsql immutable as $$
declare n text := g_clean(p, 60);
begin
  if char_length(n) < 2 or char_length(n) > 60 then
    perform g_fail('400', 'Nom 2–60 belgidan iborat bo‘lsin.');
  end if;
  if n ~ '[<>]' then
    perform g_fail('400', 'Nomda < yoki > belgilaridan foydalanmang.');
  end if;
  return n;
end $$;

-- ---------- crypto / auth ----------
create or replace function public.g_hash_pass(p text) returns text
language sql security definer set search_path = public, extensions as $$
  select extensions.crypt(p, extensions.gen_salt('bf', 10))
$$;

create or replace function public.g_verify_pass(p text, stored text) returns boolean
language sql security definer set search_path = public, extensions as $$
  select stored is not null and stored = extensions.crypt(coalesce(p, ''), stored)
$$;

create or replace function public.g_token_hash(t text) returns text
language sql immutable as $$
  select encode(sha256(convert_to(coalesce(t, ''), 'UTF8')), 'hex')
$$;

create or replace function public.g_new_token() returns text
language sql volatile as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=')
$$;

create or replace function public.g_new_ref_code() returns text
language plpgsql volatile as $$
declare c text; i int := 0;
begin
  loop
    c := upper(encode(extensions.gen_random_bytes(4), 'hex'));
    exit when not exists (select 1 from users where ref_code = c);
    i := i + 1;
    exit when i >= 20;
  end loop;
  return c;
end $$;

create or replace function public.g_public_user(u public.users) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'id', u.id,
    'username', u.username,
    'role', u.role,
    'display_name', coalesce(u.display_name, ''),
    'bio', coalesce(u.bio, ''),
    'avatar', coalesce(u.avatar, ''),
    'ref_code', u.ref_code,
    'created_at', u.created_at
  )
$$;

create or replace function public.g_user_by_token(p_token text) returns setof public.users
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
  if p_token is null or p_token = '' then return; end if;
  v_hash := g_token_hash(p_token);
  return query
    select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = v_hash;
  if found then
    update sessions set last_seen = g_now() where token_hash = v_hash;
  end if;
end $$;

-- Same lookup but does not touch last_seen (safe for read-only helpers).
create or replace function public.g_peek_user(p_token text) returns setof public.users
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_token is null or p_token = '' then return; end if;
  return query
    select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = g_token_hash(p_token);
end $$;

create or replace function public.g_require_user(p_token text) returns public.users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.users;
begin
  if p_token is null or p_token = '' then
    perform g_fail('401', 'Avval hisobingizga kiring.');
  end if;
  select us.* into u from g_user_by_token(p_token) us;
  if not found then
    perform g_fail('401', 'Avval hisobingizga kiring.');
  end if;
  return u;
end $$;

create or replace function public.g_require_admin(p_token text) returns public.users
language plpgsql security definer set search_path = public, extensions as $$
declare u public.users;
begin
  u := g_require_user(p_token);
  if u.role <> 'admin' then
    perform g_fail('403', 'Bu amal faqat admin uchun.');
  end if;
  return u;
end $$;

create or replace function public.g_create_session(p_user_id bigint) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare t text := g_new_token(); v_now bigint := g_now();
begin
  insert into sessions(token_hash, user_id, created_at, last_seen)
  values (g_token_hash(t), p_user_id, v_now, v_now);
  return t;
end $$;

-- ---------- notifications / audit ----------
create or replace function public.g_notify(p_user bigint, p_type text, p_title text, p_body text default '', p_link text default '')
returns bigint
language plpgsql security definer set search_path = public, extensions as $$
declare v_id bigint;
begin
  insert into notifications(user_id, type, title, body, link, created_at)
  values (p_user, p_type, p_title, coalesce(p_body, ''), coalesce(p_link, ''), g_now())
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.g_audit(p_actor bigint, p_action text, p_target text default '', p_details jsonb default '{}'::jsonb)
returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  insert into audit_log(actor_id, action, target, details, created_at)
  values (p_actor, p_action, coalesce(p_target, ''), coalesce(p_details::text, ''), g_now());
end $$;

-- ---------- image data-url validation ----------
create or replace function public.g_decode_dataurl(p_data text, p_max_bytes int)
returns jsonb
language plpgsql immutable as $$
declare
  m text[];
  v_mime text;
  v_bytes bytea;
begin
  m := regexp_match(coalesce(p_data, ''), '^data:(image/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$', 'i');
  if m is null then
    perform g_fail('400', 'Faqat JPG, PNG yoki WebP rasm yuklang.');
  end if;
  v_mime := lower(m[1]);
  if v_mime = 'image/jpg' then v_mime := 'image/jpeg'; end if;
  v_bytes := decode(regexp_replace(m[2], '\s+', '', 'g'), 'base64');
  if length(v_bytes) = 0 then
    perform g_fail('400', 'Rasm bo‘sh.');
  end if;
  if length(v_bytes) > p_max_bytes then
    perform g_fail('413', 'Rasm hajmi juda katta (maksimal 8 MB).');
  end if;
  if not (
    (v_mime = 'image/jpeg' and length(v_bytes) > 3
      and get_byte(v_bytes, 0) = 255 and get_byte(v_bytes, 1) = 216 and get_byte(v_bytes, 2) = 255)
    or (v_mime = 'image/png' and length(v_bytes) > 8
      and substring(v_bytes from 1 for 8) = decode('89504e470d0a1a0a', 'hex'))
    or (v_mime = 'image/webp' and length(v_bytes) > 12
      and convert_from(substring(v_bytes from 1 for 4), 'SQL_ASCII') = 'RIFF'
      and convert_from(substring(v_bytes from 9 for 4), 'SQL_ASCII') = 'WEBP')
  ) then
    perform g_fail('400', 'Fayl haqiqiy JPG, PNG yoki WebP rasm emas.');
  end if;
  return jsonb_build_object(
    'mime', v_mime,
    'ext', case v_mime when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end,
    'b64', encode(v_bytes, 'base64')
  );
end $$;

create or replace function public.g_cfg(p_key text, p_default bigint) returns bigint
language sql security definer set search_path = public, extensions as $$
  select coalesce((select value from garden_config where key = p_key), p_default)
$$;
