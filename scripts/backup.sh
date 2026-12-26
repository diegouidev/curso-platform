#!/usr/bin/env bash
# Consistent snapshot of the database and covers into backups/, keeping the newest $KEEP.
#
#   scripts/backup.sh [compose-file]       (default: docker-compose.prod.yml)
#
# Safe while the app is running. Restore with scripts/restore.sh.
#
# A backup holds the database, with the Google tokens encrypted by FIELD_ENCRYPTION_KEY from
# .env: whoever reads both can use the tokens. Backups are readable by their owner only;
# copy them off the VPS without the .env (docs/deploy.md, "Backups automáticos").
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

compose_file=${1:-docker-compose.prod.yml}
keep=${KEEP:-14}
name="curso-platform-$(date +%Y%m%d-%H%M%S).tar.gz"
compose=(docker compose -f "$compose_file")

mkdir -p backups
chmod 700 backups
"${compose[@]}" exec -T backend python manage.py backup_data "/tmp/$name" >/dev/null
"${compose[@]}" cp "backend:/tmp/$name" "backups/$name"
"${compose[@]}" exec -T backend rm -f "/tmp/$name"
# docker cp keeps the container's file mode: tighten this one and any older ones.
chmod 600 backups/curso-platform-*.tar.gz

# Rotation: newest first, delete from the (keep+1)-th on.
ls -1t backups/curso-platform-*.tar.gz | tail -n +$((keep + 1)) | xargs -r rm --
echo "backups/$name"
