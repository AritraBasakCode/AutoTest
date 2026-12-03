CREATE TABLE IF NOT EXISTS public.test_templates (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    instructions TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    enabled BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE public.test_templates ENABLE ROW LEVEL SECURITY;

INSERT INTO public.test_templates (id, title, description, instructions, sort_order, enabled)
VALUES
    ('login-credentials', 'Login and credentials', 'Successful login, invalid credentials, safe errors, and configured retry limits.', 'Test successful authentication and invalid credentials. Check that failures do not reveal whether an account exists or expose secrets. Cover retry limits, lockout, and retry reset only if the supplied code implements them. Mock password storage, hashing, persistence, and clocks at the project’s existing boundaries; never use real accounts or network services.', 10, TRUE),
    ('otp-lifecycle', 'OTP lifecycle', 'OTP creation, valid and invalid verification, expiry, reuse, resend, and limits.', 'Test OTP generation using deterministic mocks or injected randomness; do not make statistical randomness assertions. Cover acceptance of a valid code, rejection of an invalid code, expiry including the boundary where practical, and rejection of reused/consumed codes. Cover resend invalidation and attempt/rate limits only when implemented in the supplied code. Mock clocks, storage, and email/SMS delivery; do not send real messages or contact services.', 20, TRUE),
    ('api-access-validation', 'API access and validation', 'Authentication/authorization, invalid input, response contracts, and expected errors.', 'Test the supplied API handler or service’s authenticated and unauthenticated behavior, authorization decisions, malformed/missing input, expected status/result shape, and handled dependency failures where applicable. Mock repositories and outbound clients; do not make network calls or require a live database. Only cover behavior shown in the supplied source and helpers.', 30, TRUE),
    ('service-edge-cases', 'Service edge cases', 'Empty, missing, boundary, and failure inputs for the selected service.', 'Test the selected service’s meaningful empty, missing, malformed, and boundary inputs plus its documented error handling. Mock external dependencies. Do not invent requirements or expected values; derive assertions only from the supplied code and existing test examples.', 40, TRUE)
ON CONFLICT (id) DO UPDATE SET
    title = EXCLUDED.title,
    description = EXCLUDED.description,
    instructions = EXCLUDED.instructions,
    sort_order = EXCLUDED.sort_order,
    enabled = EXCLUDED.enabled;
