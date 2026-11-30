-- Persist the optional per-run unit-test file selection for hosted runners.
alter table public.runs
  add column if not exists test_files_json text not null default '[]';
