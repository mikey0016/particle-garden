-- Zarralar bog'i — Supabase (PostgreSQL) schema.
-- All tables live in public, are protected by RLS (no direct anon access) and
-- are only touched through SECURITY DEFINER RPC functions in 02..07.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.users (
  id bigint generated always as identity primary key,
  username text not null,
  pass_hash text not null,
  role text not null default 'user' check (role in ('user','admin')),
  display_name text not null default '',
  bio text not null default '',
  avatar text not null default '',
  ref_code text not null unique,
  created_at bigint not null
);
create unique index if not exists users_username_lower_uidx on public.users (lower(username));

create table if not exists public.sessions (
  token_hash text primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  created_at bigint not null,
  last_seen bigint not null
);
create index if not exists idx_sessions_user on public.sessions(user_id);

create table if not exists public.ratings (
  user_id bigint not null references public.users(id) on delete cascade,
  scene text not null,
  stars integer not null check (stars between 1 and 5),
  updated_at bigint not null,
  primary key (user_id, scene)
);
create index if not exists idx_ratings_scene on public.ratings(scene);

create table if not exists public.saved (
  user_id bigint not null references public.users(id) on delete cascade,
  scene text not null,
  created_at bigint not null,
  primary key (user_id, scene)
);

create table if not exists public.comments (
  id bigint generated always as identity primary key,
  scene text not null,
  user_id bigint not null references public.users(id) on delete cascade,
  body text not null,
  created_at bigint not null
);
create index if not exists idx_comments_scene on public.comments(scene, id);

create table if not exists public.scene_names (
  obj_key text primary key,
  name text not null,
  updated_at bigint not null,
  updated_by bigint references public.users(id) on delete set null
);

create table if not exists public.rename_rounds (
  id bigint generated always as identity primary key,
  obj_key text not null,
  started_at bigint not null,
  ends_at bigint not null,
  status text not null default 'open' check (status in ('open','tied','closed')),
  winner_proposal_id bigint,
  resolved_by bigint references public.users(id) on delete set null,
  closed_at bigint
);
create index if not exists idx_rounds_obj on public.rename_rounds(obj_key, status);
create index if not exists idx_rounds_status on public.rename_rounds(status, ends_at);

create table if not exists public.name_proposals (
  id bigint generated always as identity primary key,
  round_id bigint not null references public.rename_rounds(id) on delete cascade,
  obj_key text not null,
  user_id bigint not null references public.users(id) on delete cascade,
  name text not null,
  created_at bigint not null
);
create index if not exists idx_proposals_round on public.name_proposals(round_id);

create table if not exists public.name_votes (
  round_id bigint not null references public.rename_rounds(id) on delete cascade,
  user_id bigint not null references public.users(id) on delete cascade,
  proposal_id bigint not null references public.name_proposals(id) on delete cascade,
  created_at bigint not null,
  primary key (round_id, user_id)
);
create index if not exists idx_votes_proposal on public.name_votes(proposal_id);

create table if not exists public.name_history (
  id bigint generated always as identity primary key,
  obj_key text not null,
  old_name text,
  new_name text not null,
  proposal_id bigint,
  decided_by bigint references public.users(id) on delete set null,
  created_at bigint not null
);
create index if not exists idx_history_obj on public.name_history(obj_key, id);

create table if not exists public.referrals (
  id bigint generated always as identity primary key,
  referrer_id bigint not null references public.users(id) on delete cascade,
  referred_id bigint not null unique references public.users(id) on delete cascade,
  created_at bigint not null
);
create index if not exists idx_referrals_referrer on public.referrals(referrer_id);

create table if not exists public.image_orders (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  referral_id bigint not null unique references public.referrals(id) on delete restrict,
  title text not null,
  note text not null default '',
  method text not null check (method in ('particles','classic','ascii','3d')),
  source_file text not null default 'source',
  source_mime text not null default 'image/jpeg',
  result_file text,
  result_mime text,
  status text not null default 'pending' check (status in ('pending','processing','ready','rejected')),
  admin_note text not null default '',
  created_at bigint not null,
  accepted_at bigint,
  due_at bigint,
  ready_at bigint,
  updated_at bigint not null
);
create index if not exists idx_orders_user on public.image_orders(user_id, id);

create table if not exists public.order_files (
  order_id bigint not null references public.image_orders(id) on delete cascade,
  kind text not null check (kind in ('source','result')),
  mime text not null,
  data bytea not null,
  primary key (order_id, kind)
);

create table if not exists public.notifications (
  id bigint generated always as identity primary key,
  user_id bigint not null references public.users(id) on delete cascade,
  type text not null,
  title text not null,
  body text not null default '',
  link text not null default '',
  read_at bigint,
  created_at bigint not null
);
create index if not exists idx_notif_user on public.notifications(user_id, read_at, id);

create table if not exists public.custom_scenes (
  id text primary key,
  name text not null,
  date text not null default '',
  hue text not null default '#ffb4c8',
  gain real not null default 1.55,
  edge_soft real not null default 1.0,
  seed bigint not null default 77,
  image_file text not null default 'stored',
  image_mime text not null default 'image/jpeg',
  thumb_file text not null default 'stored',
  created_at bigint not null,
  created_by bigint references public.users(id) on delete set null
);

create table if not exists public.scene_files (
  scene_id text not null references public.custom_scenes(id) on delete cascade,
  kind text not null check (kind in ('image','thumb')),
  mime text not null,
  data bytea not null,
  primary key (scene_id, kind)
);

create table if not exists public.audit_log (
  id bigint generated always as identity primary key,
  actor_id bigint references public.users(id) on delete set null,
  action text not null,
  target text not null default '',
  details text not null default '',
  created_at bigint not null
);
create index if not exists idx_audit_created on public.audit_log(id);

create table if not exists public.garden_config (
  key text primary key,
  value bigint not null
);

insert into public.garden_config(key, value) values ('round_ms', 86400000) on conflict (key) do nothing;
insert into public.garden_config(key, value) values ('order_due_ms', 21600000) on conflict (key) do nothing;

-- Lock every table down: no direct anon/authenticated access, RPC only.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
