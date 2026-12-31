#!/bin/sh
set -eu

# This password stays inside the local Docker stack. GoTrue does not use the
# PostgreSQL superuser, and no database port is exposed to the host.
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=ON_ERROR_STOP=1 \
  --set=auth_password="$BUMP_LOCAL_SUPABASE_AUTH_DB_PASSWORD" <<'SQL'
CREATE ROLE supabase_auth_admin LOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOSUPERUSER PASSWORD :'auth_password';
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth, public;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;
SQL
