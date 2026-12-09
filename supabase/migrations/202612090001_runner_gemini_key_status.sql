alter table public.runners
  add column if not exists gemini_configured boolean not null default false;
