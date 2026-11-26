-- AutoTest shared workspace schema.
-- The browser must not use the service role key or connect directly to Postgres.
-- FastAPI authenticates Supabase Auth tokens and applies owner_id filters.

create table if not exists public.projects (
  id text primary key,
  name text not null,
  root text not null,
  manager text not null,
  scripts_json text not null default '{}',
  created_at text not null,
  frontend_url text,
  backend_url text,
  owner_id text not null,
  source_type text not null default 'local',
  frontend_root text,
  backend_root text,
  runner_id text,
  analysis_json text
);

create table if not exists public.runs (
  id text primary key,
  project_id text not null references public.projects(id) on delete cascade,
  kind text not null check (kind in ('unit', 'e2e', 'security')),
  status text not null check (status in ('queued', 'running', 'passed', 'failed', 'cancelled')),
  command text not null,
  started_at text not null,
  finished_at text,
  exit_code integer,
  codebase text not null default 'single',
  output text not null default '',
  error text
);

create table if not exists public.runners (
  id text primary key,
  owner_id text not null,
  name text not null,
  token_hash text not null unique,
  created_at text not null,
  last_seen_at text,
  revoked_at text,
  os_name text,
  architecture text,
  strix_available boolean not null default false,
  docker_available boolean not null default false
);

create table if not exists public.runner_pairing_codes (
  code_hash text primary key,
  owner_id text not null,
  expires_at text not null,
  created_at text not null
);

create table if not exists public.strix_proxy_tokens (
  token_hash text primary key,
  owner_id text not null,
  runner_id text not null references public.runners(id) on delete cascade,
  run_id text not null references public.runs(id) on delete cascade,
  expires_at text not null,
  request_count integer not null default 0,
  revoked_at text
);

create table if not exists public.runner_tasks (
  id text primary key,
  project_id text not null references public.projects(id) on delete cascade,
  runner_id text not null,
  owner_id text not null,
  task_type text not null,
  payload_json text not null,
  status text not null check (status in ('queued', 'running', 'completed', 'failed')),
  result_json text,
  error text,
  created_at text not null,
  finished_at text
);

create index if not exists projects_owner_created on public.projects(owner_id, created_at desc);
create index if not exists projects_runner on public.projects(runner_id);
create index if not exists runs_project_started on public.runs(project_id, started_at desc);
create index if not exists runner_pairing_expiry on public.runner_pairing_codes(expires_at);
create index if not exists strix_proxy_run on public.strix_proxy_tokens(run_id);
create index if not exists runner_tasks_queue on public.runner_tasks(runner_id, status, created_at);
create unique index if not exists one_active_run_per_project
  on public.runs(project_id) where status in ('queued', 'running');

alter table public.projects enable row level security;
alter table public.runs enable row level security;
alter table public.runners enable row level security;
alter table public.runner_pairing_codes enable row level security;
alter table public.strix_proxy_tokens enable row level security;
alter table public.runner_tasks enable row level security;

-- API access is exclusively through FastAPI with server-side ownership checks.
-- Keep these tables inaccessible to direct browser Data API access.
revoke all on public.projects from anon, authenticated;
revoke all on public.runs from anon, authenticated;
revoke all on public.runners from anon, authenticated;
revoke all on public.runner_pairing_codes from anon, authenticated;
revoke all on public.strix_proxy_tokens from anon, authenticated;
revoke all on public.runner_tasks from anon, authenticated;
