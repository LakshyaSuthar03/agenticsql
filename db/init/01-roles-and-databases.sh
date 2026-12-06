#!/bin/bash
# Runs once, on first start of an empty Postgres volume.
# Creates the roles and the two databases. Tables are created by migrations.
#
#   qp_app         owns querypilot_app (users, query history). Never used for generated SQL.
#   qp_demo_owner  owns demo_ecommerce; used only by migrations and the seed script.
#   qp_readonly    SELECT-only on demo_ecommerce.public; runs LLM-generated SQL.
set -euo pipefail

: "${APP_DB_PASSWORD:?APP_DB_PASSWORD is required}"
: "${DEMO_OWNER_PASSWORD:?DEMO_OWNER_PASSWORD is required}"
: "${READONLY_DB_PASSWORD:?READONLY_DB_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v app_pw="$APP_DB_PASSWORD" \
  -v owner_pw="$DEMO_OWNER_PASSWORD" \
  -v ro_pw="$READONLY_DB_PASSWORD" <<'EOSQL'
CREATE ROLE qp_app LOGIN PASSWORD :'app_pw';
CREATE ROLE qp_demo_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE qp_readonly LOGIN PASSWORD :'ro_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT CONNECTION LIMIT 20;

-- Session defaults for the read-only role. The executor also sets these per
-- transaction; the role-level values are a backstop if a connection is misused.
ALTER ROLE qp_readonly SET default_transaction_read_only = on;
ALTER ROLE qp_readonly SET statement_timeout = '5s';
ALTER ROLE qp_readonly SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE qp_readonly SET search_path = public;

CREATE DATABASE querypilot_app OWNER qp_app;
CREATE DATABASE demo_ecommerce OWNER qp_demo_owner;

-- By default every role may CONNECT to every database. Close that.
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE ALL ON DATABASE querypilot_app FROM PUBLIC;
REVOKE ALL ON DATABASE demo_ecommerce FROM PUBLIC;
GRANT CONNECT ON DATABASE demo_ecommerce TO qp_readonly;
EOSQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname demo_ecommerce <<'EOSQL'
ALTER SCHEMA public OWNER TO qp_demo_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO qp_readonly;
-- Tables created later by qp_demo_owner in public become readable (only) by qp_readonly.
ALTER DEFAULT PRIVILEGES FOR ROLE qp_demo_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO qp_readonly;
-- Migration bookkeeping lives outside public so qp_readonly cannot see it.
CREATE SCHEMA migrations AUTHORIZATION qp_demo_owner;
EOSQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname querypilot_app <<'EOSQL'
ALTER SCHEMA public OWNER TO qp_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
EOSQL
