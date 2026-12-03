CREATE TABLE IF NOT EXISTS public.project_template_tests (
    project_id TEXT NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
    owner_id TEXT NOT NULL,
    codebase TEXT NOT NULL,
    template_id TEXT NOT NULL,
    source_file TEXT NOT NULL DEFAULT '',
    test_file TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, codebase, template_id)
);

CREATE INDEX IF NOT EXISTS project_template_tests_owner_project
    ON public.project_template_tests (owner_id, project_id);

ALTER TABLE public.project_template_tests ENABLE ROW LEVEL SECURITY;
