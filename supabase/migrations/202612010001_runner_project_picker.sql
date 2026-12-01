-- Allow a runner-level folder selection before any project has been registered.
alter table public.runner_tasks
  alter column project_id drop not null;
