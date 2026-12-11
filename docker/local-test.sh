#!/usr/bin/env bash
# Lance les tests serveur dans des conteneurs jetables.
# usage: docker/local-test.sh <labels...>
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
net="dispatcharr-test-$$"
db="$net-db"
cleanup() {
    docker stop "$db" >/dev/null 2>&1
    docker network rm "$net" >/dev/null 2>&1
}
trap cleanup EXIT
docker network create "$net" >/dev/null || exit 1
docker run -d --rm --name "$db" --network "$net" \
    --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_USER=dispatch -e POSTGRES_PASSWORD=secret -e POSTGRES_DB=dispatcharr \
    postgres:17 >/dev/null || exit 1
docker run --rm --network "$net" --entrypoint bash --tmpfs /tmp -v "$root":/src:ro --tmpfs /work \
    -e POSTGRES_HOST="$db" -e DJANGO_SECRET_KEY=test-only -e PYTHONDONTWRITEBYTECODE=1 \
    ghcr.io/dispatcharr/dispatcharr:latest -c '
        # Tests write files next to the code: work on a throwaway copy.
        tar -C /src --exclude=./.git --exclude=./.superpowers --exclude=node_modules -cf - . | tar -C /work -xf -
        cd /work
        redis-server --daemonize yes >/dev/null
        for _ in $(seq 60); do /usr/lib/postgresql/17/bin/pg_isready -h "$POSTGRES_HOST" -q && break; sleep 1; done
        sleep 2
        exec /dispatcharrpy/bin/python manage.py test "$@"
    ' _ "$@"
