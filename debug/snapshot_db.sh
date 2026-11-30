#!/usr/bin/env bash
# Snapshot EVERY table of the manuscript-studio database to gzipped CSV,
# in one REPEATABLE READ transaction (the tables agree with each other, so
# foreign keys hold on restore). install.sh takes one before applying
# pending Liquibase changesets — the schema has no usable rollbacks, so this
# is the way back (infra review F7). Also by hand, ON THE VM:
#
#   bash debug/snapshot_db.sh            # → ~/backups/ms-db-<UTC stamp>/
#   bash debug/snapshot_db.sh <dir>      # → <dir> (no pruning)
#
# Connection: the PG* environment when PGHOST is set (install.sh), else the
# database block of ~/.config/manuscript-studio/config.yaml. The VM's
# pg_dump is older than the server and refuses it; COPY works across
# versions. Keeps the newest $MS_BACKUP_KEEP (default 5) default-dir
# snapshots. Restore is manual: \copy each file FROM … CSV HEADER into a
# schema at the snapshot's changeset level (its databasechangelog.csv.gz),
# triggers disabled, then setval the sequences.
set -euo pipefail

if [[ -z "${PGHOST:-}" ]]; then
    CONFIG_FILE="${MS_CONFIG_FILE:-$HOME/.config/manuscript-studio/config.yaml}"
    get_config() {
        grep "^[[:space:]]*$1:" "$CONFIG_FILE" | head -1 | sed "s/.*$1:[[:space:]]*[\"']*\([^\"']*\)[\"']*/\1/"
    }
    PGHOST=$(get_config host); PGPORT=$(get_config port); PGDATABASE=$(get_config name)
    PGUSER=$(get_config user); PGPASSWORD=$(get_config password)
    export PGHOST PGPORT PGDATABASE PGUSER PGPASSWORD
fi

ROOT="${MS_BACKUP_DIR:-$HOME/backups}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
OUT="${1:-$ROOT/ms-db-$STAMP}"
umask 077
mkdir -p "$OUT"

psqlq() { psql -X -v ON_ERROR_STOP=1 -Atq "$@"; }

mapfile -t TABLES < <(psqlq -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")
if [[ ${#TABLES[@]} -eq 0 ]]; then
    rmdir "$OUT" 2>/dev/null || true
    echo "snapshot: no tables yet (a fresh database) — nothing to save"
    exit 0
fi

# One session, one snapshot: every \copy and every count sees the same data.
SQL="$OUT/.snapshot.sql"
{
    echo "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
    for t in "${TABLES[@]}"; do
        echo "\\copy (SELECT * FROM \"$t\") TO '$OUT/$t.csv' WITH (FORMAT csv, HEADER)"
        echo "SELECT '$t' || E'\\t' || count(*) FROM \"$t\";"
    done
    echo "COMMIT;"
} > "$SQL"
psqlq -f "$SQL" > "$OUT/MANIFEST"
rm -f "$SQL"
gzip "$OUT"/*.csv

rows=$(awk -F'\t' '{ s += $2 } END { print s + 0 }' "$OUT/MANIFEST")
echo "snapshot: ${#TABLES[@]} tables, $rows rows, $(du -sh "$OUT" | cut -f1) → $OUT"

if [[ $# -eq 0 ]]; then
    KEEP="${MS_BACKUP_KEEP:-5}"
    ls -1d "$ROOT"/ms-db-* 2>/dev/null | sort -r | tail -n +$((KEEP + 1)) | xargs -r rm -rf --
fi
