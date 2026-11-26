-- Safe to apply after the initial schema; also adds the queue for existing deployments.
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

create index if not exists runner_tasks_queue
  on public.runner_tasks(runner_id, status, created_at);

alter table public.runner_tasks enable row level security;
revoke all on public.runner_tasks from anon, authenticated;
