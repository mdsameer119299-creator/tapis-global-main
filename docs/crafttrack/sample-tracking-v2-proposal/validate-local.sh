#!/usr/bin/env bash
# Thin wrapper: the single maintained local validation lives in scripts/. Throwaway local Postgres only; never touches Staging or Production.
exec bash "$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/crafttrack-sample-tracking-pg.test.sh" "$@"
