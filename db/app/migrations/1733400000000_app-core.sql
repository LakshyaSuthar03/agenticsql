-- Up Migration
CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       text NOT NULL UNIQUE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  name          text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'analyst' CHECK (role IN ('admin', 'analyst')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_tenant_id_idx ON users (tenant_id);

-- Registry of analytics databases a tenant may query. Credentials are NOT stored
-- here: the AI service maps the id to a connection URL from its own environment.
CREATE TABLE databases (
  id           text PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  display_name text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX databases_tenant_id_idx ON databases (tenant_id);

CREATE TABLE queries (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants (id),
  user_id           uuid NOT NULL REFERENCES users (id),
  database_id       text NOT NULL REFERENCES databases (id),
  question          text NOT NULL,
  status            text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  generated_sql     text,
  columns           jsonb,
  rows              jsonb,
  row_count         integer,
  truncated         boolean NOT NULL DEFAULT false,
  explanation       text,
  chart             jsonb,
  error_code        text,
  error_message     text,
  execution_time_ms integer,
  total_time_ms     integer,
  prompt_version    text,
  model             text,
  token_usage       jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  completed_at      timestamptz
);
CREATE INDEX queries_history_idx ON queries (tenant_id, user_id, created_at DESC, id DESC);

-- Bootstrap reference data: the demo tenant and its demo database.
INSERT INTO tenants (id, slug, name)
VALUES ('00000000-0000-4000-8000-000000000001', 'demo', 'Demo Company');
INSERT INTO databases (id, tenant_id, display_name)
VALUES ('demo-db', '00000000-0000-4000-8000-000000000001', 'Demo E-commerce');

-- Down Migration
DROP TABLE queries;
DROP TABLE databases;
DROP TABLE users;
DROP TABLE tenants;
