#!/usr/bin/env bash
# Manuscript Studio Installation Script
# One-liner: bash <(curl -fsSL https://raw.githubusercontent.com/slackwing/manuscript-studio/main/install.sh)
# (the <(...) form keeps stdin on the terminal so prompts work; see prompt_yn)
#
# SCRIPT_VERSION: bump on EVERY change to this file (CLAUDE.md N3).
# Format: YYYY-MM-DD.N (N increments within the same day).
SCRIPT_VERSION="2026-11-30.3"

set -euo pipefail

# ---- Argument parsing ----
DEV_MODE=0
for arg in "$@"; do
    case "$arg" in
        --dev) DEV_MODE=1 ;;
    esac
done

# ---- Configuration ----
if [[ "$DEV_MODE" == "1" ]]; then
    # Dev mode: separate namespace so it can coexist with a production install.
    CONFIG_DIR="$HOME/.config/manuscript-studio-dev"
    CONFIG_FILE="$CONFIG_DIR/config.yaml"
    CONFIG_SOURCE_TEMPLATE="config.dev.yaml"
else
    CONFIG_DIR="$HOME/.config/manuscript-studio"
    CONFIG_FILE="$CONFIG_DIR/config.yaml"
    CONFIG_SOURCE_TEMPLATE="config.example.yaml"
fi
REPO_URL="https://github.com/slackwing/manuscript-studio"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Logging functions
log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }
log_step() { echo -e "${BLUE}[STEP]${NC} $1"; }

# Tee everything that follows into install.log so each deploy is auditable
# (you can `tail $CONFIG_DIR/logs/install.log` to see when the last redeploy
# ran and whether it succeeded). Created here so even early failures get
# captured. Uses a process substitution so terminal output is unchanged.
mkdir -p "$CONFIG_DIR/logs"
INSTALL_LOG="$CONFIG_DIR/logs/install.log"
{
    echo ""
    echo "================================================================"
    echo "Install run starting: $(date -u +'%Y-%m-%dT%H:%M:%SZ')"
    echo "Script version: $SCRIPT_VERSION"
    echo "Args: $*"
    echo "User: $(whoami)@$(hostname)"
    echo "================================================================"
} >> "$INSTALL_LOG"
exec > >(tee -a "$INSTALL_LOG") 2>&1
trap 'echo "Install run finished: $(date -u +%Y-%m-%dT%H:%M:%SZ) exit=$?" >> "$INSTALL_LOG"' EXIT

# prompt_yn: prompt user yes/no, default Yes. Returns 0 for yes, 1 for no.
# Works under `bash <(curl ...)` because stdin stays attached to the terminal.
# Non-interactive (no TTY) → auto-yes so CI/pipes don't hang.
prompt_yn() {
    local question="$1"
    if [[ ! -t 0 ]]; then
        log_info "$question [auto-yes: non-interactive]"
        return 0
    fi
    local reply
    read -rp "$(echo -e "${YELLOW}[?]${NC} $question [Y/n]: ")" reply
    case "$reply" in
        ""|y|Y|yes|YES) return 0 ;;
        *) return 1 ;;
    esac
}

# Header
echo "========================================="
echo "   Manuscript Studio Installation"
echo "   Script version: $SCRIPT_VERSION"
if [[ "$DEV_MODE" == "1" ]]; then
    echo "   Mode: DEV (using $CONFIG_DIR)"
fi
echo "========================================="
echo ""
log_info "Config file: $CONFIG_FILE"
echo ""

# Step 1: Check for configuration file
log_step "Checking for configuration file..."

if [[ ! -f "$CONFIG_FILE" ]]; then
    log_info "Creating configuration directory at $CONFIG_DIR"
    mkdir -p "$CONFIG_DIR"
    mkdir -p "$CONFIG_DIR/logs"
    mkdir -p "$CONFIG_DIR/repos"

    if [[ "$DEV_MODE" == "1" ]]; then
        # Dev mode: copy the committed config.dev.yaml from the local checkout.
        SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        if [[ -f "$SCRIPT_DIR/$CONFIG_SOURCE_TEMPLATE" ]]; then
            cp "$SCRIPT_DIR/$CONFIG_SOURCE_TEMPLATE" "$CONFIG_FILE"
            log_info "Copied $CONFIG_SOURCE_TEMPLATE to $CONFIG_FILE"
        else
            log_error "Dev config template not found at $SCRIPT_DIR/$CONFIG_SOURCE_TEMPLATE"
        fi
    else
        log_info "Downloading configuration template..."
        # -f: fail on HTTP errors instead of writing an error page into config.yaml
        curl -fsSL "$REPO_URL/raw/main/$CONFIG_SOURCE_TEMPLATE" -o "$CONFIG_FILE" || {
            log_error "Failed to download configuration template"
        }

        # Replace REPLACE_ME_OR_SERVER_WONT_START secret placeholders with
        # freshly-generated random tokens so the user only needs to fill in
        # database/repo specifics, not handcraft cryptographic secrets.
        if command -v openssl &>/dev/null; then
            log_info "Generating random secrets in $CONFIG_FILE..."
            for field in system_token webhook_secret; do
                token=$(openssl rand -hex 32)
                # In-place replace just the line for this field. macOS sed
                # needs an empty extension arg; GNU sed accepts -i with no arg.
                # Use [[:space:]] (POSIX class) — BSD sed BRE does not support \s.
                if sed --version &>/dev/null; then
                    sed -i "s|^\([[:space:]]*${field}:[[:space:]]*\)\"REPLACE_ME_OR_SERVER_WONT_START\"|\1\"${token}\"|" "$CONFIG_FILE"
                else
                    sed -i "" "s|^\([[:space:]]*${field}:[[:space:]]*\)\"REPLACE_ME_OR_SERVER_WONT_START\"|\1\"${token}\"|" "$CONFIG_FILE"
                fi
            done
        else
            log_warn "openssl not found — secrets in $CONFIG_FILE remain as REPLACE_ME placeholders."
            log_warn "Install openssl, or replace those values yourself with: openssl rand -hex 32"
        fi

        log_warn "Configuration template created at: $CONFIG_FILE"
        echo ""
        echo "Please edit this file with your settings (in order):"
        echo "  1. Database connection details (replace REPLACE_ME password)"
        echo "  2. File paths (private_dir)"
        echo "  3. Manuscript repository settings (URL, branch, path, auth_token)"
        echo "  4. Admin password (replace REPLACE_ME)"
        echo ""
        echo "Cryptographic secrets (system/webhook) have been generated for you."
        echo "Then run this script again to complete installation."
        exit 0
    fi
fi

log_info "Configuration file found"

# Step 2: Check dependencies
log_step "Checking system dependencies..."

check_dependency() {
    local cmd=$1
    local name=${2:-$1}
    if ! command -v "$cmd" &> /dev/null; then
        log_error "$name is not installed. Please install it and try again."
    fi
    log_info "✓ $name found"
}

check_dependency docker "Docker"
check_dependency git "Git"
check_dependency psql "PostgreSQL client"

# Step 3: Parse configuration
log_step "Parsing configuration..."

# Simple config parsing (requires proper YAML values)
get_config() {
    grep "^[[:space:]]*$1:" "$CONFIG_FILE" | head -1 | sed "s/.*$1:[[:space:]]*[\"']*\([^\"']*\)[\"']*/\1/"
}

DB_HOST=$(get_config "host")
DB_PORT=$(get_config "port")
DB_NAME=$(get_config "name")
DB_USER=$(get_config "user")
DB_PASSWORD=$(get_config "password")
PRIVATE_DIR=$(get_config "private_dir")
MANUSCRIPT_REPOS_DIR="$CONFIG_DIR/repos"
MANUSCRIPT_REPO_URL=$(grep -A5 "repository:" "$CONFIG_FILE" | grep "url:" | head -1 | sed 's/.*url:[[:space:]]*"\(.*\)".*/\1/')
MANUSCRIPT_NAME=$(grep -A5 "manuscripts:" "$CONFIG_FILE" | grep "name:" | head -1 | sed 's/.*name:[[:space:]]*"\(.*\)".*/\1/')

# Expand paths
PRIVATE_DIR="${PRIVATE_DIR/#\~/$HOME}"

log_info "Database: $DB_USER@$DB_HOST:$DB_PORT/$DB_NAME"
log_info "Private directory: $PRIVATE_DIR"
log_info "Manuscript: $MANUSCRIPT_NAME ($MANUSCRIPT_REPO_URL)"

# Step 4: Test database connection
log_step "Testing database connection..."

log_info "psql -h $DB_HOST -p $DB_PORT -U $DB_USER -d $DB_NAME"
DB_ERR=$(PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -c "SELECT 1;" 2>&1 >/dev/null) && {
    log_info "Database connection OK"
} || {
    log_warn "Cannot connect to database:"
    echo "$DB_ERR" | sed 's/^/    /'

    # If the only problem is that the database doesn't exist, offer to create it.
    if echo "$DB_ERR" | grep -qi "database .* does not exist"; then
        if prompt_yn "Create database \"$DB_NAME\" on $DB_HOST:$DB_PORT?"; then
            if PGPASSWORD="$DB_PASSWORD" createdb -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME" 2>&1; then
                log_info "Created database $DB_NAME"
            else
                log_warn "Failed to create database (continuing; the user may lack CREATEDB)"
            fi
        fi
    else
        # Anything else (bad password, unreachable host, ...) is not
        # recoverable here — nothing later in the install can succeed.
        log_error "Unexpected database connection failure. Check the database settings (host/port/user/password) in $CONFIG_FILE and re-run."
    fi
}

# Step 5: Validate directories
log_step "Validating directories..."

if [[ ! -d "$PRIVATE_DIR" ]]; then
    log_warn "Private directory does not exist: $PRIVATE_DIR"
    if prompt_yn "Create it (and chown to $USER if sudo is available)?"; then
        if mkdir -p "$PRIVATE_DIR" 2>/dev/null; then
            log_info "Created $PRIVATE_DIR"
        elif command -v sudo &>/dev/null; then
            sudo mkdir -p "$PRIVATE_DIR" && sudo chown -R "$USER:$USER" "$PRIVATE_DIR" \
                && log_info "Created $PRIVATE_DIR (as sudo, chowned to $USER)" \
                || log_error "Failed to create $PRIVATE_DIR even with sudo"
        else
            log_error "Failed to create $PRIVATE_DIR (no write access, sudo unavailable)"
        fi
    else
        log_error "Private directory is required. Please create it manually and try again."
    fi
fi
log_info "✓ Private directory exists"

# Step 6: Clone/update manuscript repositories
log_step "Setting up manuscript repositories..."

mkdir -p "$MANUSCRIPT_REPOS_DIR"

if [[ -n "$MANUSCRIPT_REPO_URL" && -n "$MANUSCRIPT_NAME" ]]; then
    REPO_DIR="$MANUSCRIPT_REPOS_DIR/$MANUSCRIPT_NAME"

    if [[ ! -d "$REPO_DIR" ]]; then
        if [[ "$DEV_MODE" == "1" ]]; then
            log_warn "Test repo not found at $REPO_DIR. Run 'make test-repo' or testdata/init-test-repo.sh first."
        else
            log_info "Cloning manuscript repository..."
            git clone "$MANUSCRIPT_REPO_URL" "$REPO_DIR" || log_warn "Failed to clone repository"
        fi
    else
        if [[ "$DEV_MODE" == "1" ]]; then
            log_info "Using existing manuscript repository at $REPO_DIR (dev mode skips pull)"
        else
            log_info "Updating manuscript repository..."
            git -C "$REPO_DIR" pull --ff-only || log_warn "Failed to update repository"
        fi
    fi
fi

# Step 7: Download and build Docker images
log_step "Building Docker images..."

if [[ "$DEV_MODE" == "1" ]]; then
    # Dev mode: build from the local checkout (the directory containing this script).
    SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    log_info "Using local source at $SRC_DIR (dev mode)"
else
    SRC_DIR="$PRIVATE_DIR/manuscript-studio-src"

    # Clone or update Manuscript Studio
    if [[ ! -d "$SRC_DIR" ]]; then
        log_info "Cloning Manuscript Studio..."
        git clone "$REPO_URL.git" "$SRC_DIR"
    else
        log_info "Updating Manuscript Studio..."
        git -C "$SRC_DIR" pull --ff-only
    fi
fi

cd "$SRC_DIR"

# Build Liquibase image
log_info "Building Liquibase migration image..."
docker build -f Dockerfile.liquibase -t manuscript-studio-liquibase . || {
    log_error "Failed to build Liquibase image"
}

# Build main application image
log_info "Building Manuscript Studio application image..."
docker build -t manuscript-studio:latest . || {
    log_error "Failed to build application image"
}

# Drop the redeploy script in $HOME so future deploys (manual or via the
# constrained-SSH path documented inside the script) can run it without
# pulling install.sh by hand. Idempotent — overwrites a stale copy.
if [[ -f "$SRC_DIR/deploy_latest_manuscript_studio.sh" ]]; then
    cp "$SRC_DIR/deploy_latest_manuscript_studio.sh" "$HOME/deploy_latest_manuscript_studio.sh"
    chmod +x "$HOME/deploy_latest_manuscript_studio.sh"
    log_info "Installed redeploy helper at $HOME/deploy_latest_manuscript_studio.sh"
fi

# Step 8: Run database migrations
log_step "Running database migrations..."

LIQUIBASE=(docker run --rm \
    --network host \
    -e POSTGRES_HOST="$DB_HOST" \
    -e POSTGRES_PORT="$DB_PORT" \
    -e POSTGRES_DB="$DB_NAME" \
    -e POSTGRES_USER="$DB_USER" \
    -e POSTGRES_PASSWORD="$DB_PASSWORD" \
    manuscript-studio-liquibase \
    --changeLogFile=changelog/db.changelog-master.xml \
    --url="jdbc:postgresql://$DB_HOST:$DB_PORT/$DB_NAME" \
    --username="$DB_USER" \
    --password="$DB_PASSWORD")

# Changesets apply to the live database before the swap, and none has a
# usable rollback: a pending one gets a whole-database snapshot first, the
# way back if it goes wrong (infra review F7). Anything but Liquibase's
# "is up to date" counts as pending — an unreadable status snapshots too.
LB_STATUS=$("${LIQUIBASE[@]}" status 2>&1) || true
if grep -q "is up to date" <<< "$LB_STATUS"; then
    log_info "Schema is up to date"
else
    PENDING=$(grep -oE "[0-9]+ changesets? ha(s|ve) not been applied" <<< "$LB_STATUS" || echo "status unreadable")
    log_info "Pending: $PENDING — snapshotting the database first"
    PGHOST="$DB_HOST" PGPORT="$DB_PORT" PGDATABASE="$DB_NAME" PGUSER="$DB_USER" PGPASSWORD="$DB_PASSWORD" \
        bash "$SRC_DIR/debug/snapshot_db.sh" || \
        log_error "Database snapshot failed — no changeset applied; the old server is still running."
fi

"${LIQUIBASE[@]}" update || {
    # Liquibase `update` exits 0 when the database is already up to date,
    # so a nonzero exit is always a real failure.
    log_error "Database migration failed. Fix the error above and re-run."
}

# Step 8b: Upsert admin user from config
log_step "Upserting admin user..."

docker run --rm \
    --network host \
    -v "$CONFIG_FILE:/config/config.yaml:ro" \
    manuscript-studio:latest \
    admin-upsert || {
    log_error "Failed to upsert admin user. Check auth.admin_username and auth.admin_password in config."
}

# Step 9: Start the server
log_step "Starting Manuscript Studio server..."

if [[ "$DEV_MODE" == "1" ]]; then
    CONTAINER_NAME="manuscript-studio-dev-server"
else
    CONTAINER_NAME="manuscript-studio-server"
fi

# Serialize the stop → start → health-check window so two concurrent deploys
# can't interleave. The lock (fd 9) is held until this script exits.
LOCK_FILE="/tmp/manuscript-studio-deploy.lock"
exec 9>"$LOCK_FILE"
if command -v flock &>/dev/null; then
    flock -w 60 9 || log_error "Another deploy holds the lock ($LOCK_FILE). Try again shortly."
else
    log_warn "flock not available — proceeding without the deploy lock (avoid concurrent deploys)."
fi

# Keep the old container renamed aside (instead of removed) so a failed
# start or health check can roll back to it.
PREV_CONTAINER="${CONTAINER_NAME}-previous"
HAD_OLD=0

rollback_old_container() {
    if [[ "$HAD_OLD" == "1" ]]; then
        log_warn "Rolling back to the previous $CONTAINER_NAME container..."
        docker rm -f "$CONTAINER_NAME" 2>/dev/null || true
        if docker rename "$PREV_CONTAINER" "$CONTAINER_NAME" 2>/dev/null; then
            docker start "$CONTAINER_NAME" >/dev/null 2>&1 \
                && log_info "Previous container restored and restarted." \
                || log_warn "Restored previous container but failed to start it."
        else
            log_warn "Could not restore previous container ($PREV_CONTAINER)."
        fi
    fi
}

# Stop existing container if running, renaming it aside for rollback.
if docker ps -a --format '{{.Names}}' | grep -q "^${CONTAINER_NAME}$"; then
    # A stale rollback container from an earlier failed deploy would block
    # the rename; the currently-named container is the one worth keeping.
    docker rm -f "$PREV_CONTAINER" 2>/dev/null || true
    log_info "Stopping existing $CONTAINER_NAME (kept as $PREV_CONTAINER until the new one is healthy)..."
    docker stop "$CONTAINER_NAME" 2>/dev/null || true
    docker rename "$CONTAINER_NAME" "$PREV_CONTAINER"
    HAD_OLD=1
fi

# Start new container.
# Dev mode uses --network host so the container can reach Postgres on localhost:5433.
# Prod mode uses port mapping + SSH mount for private-repo pulls.
log_info "Starting $CONTAINER_NAME..."
if [[ "$DEV_MODE" == "1" ]]; then
    docker run -d \
        --name "$CONTAINER_NAME" \
        --restart unless-stopped \
        --network host \
        -v "$CONFIG_FILE:/config/config.yaml:ro" \
        -v "$CONFIG_DIR/logs:/logs" \
        -v "$MANUSCRIPT_REPOS_DIR:/repos" \
        -e MANUSCRIPT_STUDIO_REPOS_DIR=/repos \
        manuscript-studio:latest || {
        rollback_old_container
        log_error "Failed to start server"
    }
else
    # SSH directory mounted read-only into the container so git can pull
    # private manuscript repos over SSH. Defaults to $HOME/.ssh so existing
    # deploys keep working, but RECOMMENDED: point MANUSCRIPT_STUDIO_SSH_DIR
    # at a directory containing ONLY a dedicated deploy key, so the container
    # never sees your personal keys.
    SSH_MOUNT_DIR="${MANUSCRIPT_STUDIO_SSH_DIR:-$HOME/.ssh}"
    docker run -d \
        --name "$CONTAINER_NAME" \
        --restart unless-stopped \
        -p 127.0.0.1:5001:5001 \
        -v "$CONFIG_FILE:/config/config.yaml:ro" \
        -v "$CONFIG_DIR/logs:/logs" \
        -v "$MANUSCRIPT_REPOS_DIR:/repos" \
        -v "$SSH_MOUNT_DIR:/home/manuscript/.ssh:ro" \
        -e MANUSCRIPT_STUDIO_REPOS_DIR=/repos \
        manuscript-studio:latest || {
        rollback_old_container
        log_error "Failed to start server"
    }
fi

# Wait for server to be ready: retry the health endpoint for up to ~30s
# instead of a single probe after a fixed sleep.
log_info "Waiting for server to be ready..."
HEALTHY=0
for _ in $(seq 1 30); do
    # Ready = HTTP 200 ("healthy" or "degraded"); 503 "unhealthy" is not —
    # grepping the body for "healthy" matched "unhealthy" too, and refused
    # "degraded" (a normal first-boot state).
    if curl -fs -o /dev/null http://localhost:5001/readyz; then
        HEALTHY=1
        break
    fi
    sleep 1
done

# Step 10: Verify installation
log_step "Verifying installation..."

if [[ "$HEALTHY" == "1" ]]; then
    log_info "✓ Server is running and healthy!"
    if [[ "$HAD_OLD" == "1" ]]; then
        docker rm "$PREV_CONTAINER" >/dev/null 2>&1 || true
    fi
else
    rollback_old_container
    log_error "Server health check failed (no healthy response within ~30s)"
fi

# Step 11: Show next steps
echo ""
echo "========================================="
echo "   Installation Complete!"
echo "========================================="
echo ""
log_info "Manuscript Studio is running on port 5001"
echo ""

if [[ "$DEV_MODE" == "1" ]]; then
    echo "Dev server is up. Access it at: http://127.0.0.1:5001/"
    echo ""
    echo "Useful commands:"
    echo "  docker logs -f $CONTAINER_NAME      # tail server logs"
    echo "  docker stop $CONTAINER_NAME         # stop server"
    echo "  make test                           # run the test suite"
else
    echo "Next steps:"
    echo "1. Configure your web server (Apache/Nginx) to proxy to localhost:5001"
    echo ""
    echo "Example Apache configuration (path-prefix hosting under /manuscripts):"
    echo "Set server.base_path: \"/manuscripts\" in your config.yaml to match."
    echo "----------------------------------------"
    cat << 'EOF'
<Location /manuscripts>
    ProxyPass http://127.0.0.1:5001/manuscripts
    ProxyPassReverse http://127.0.0.1:5001/manuscripts
    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "https"
    RequestHeader set X-Forwarded-Port "443"
</Location>
EOF
    echo "----------------------------------------"
    echo ""
    echo "Or for a dedicated subdomain (no base_path needed):"
    echo "----------------------------------------"
    cat << 'EOF'
<VirtualHost *:443>
    ServerName manuscripts.your-domain.com

    ProxyPass / http://127.0.0.1:5001/
    ProxyPassReverse / http://127.0.0.1:5001/
    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "https"
    RequestHeader set X-Forwarded-Port "443"
</VirtualHost>
EOF
    echo "----------------------------------------"
    echo ""
    echo "2. Set up GitHub webhook (optional):"
    echo "   - URL: https://your-domain.com/api/admin/webhook"
    echo "   - Content type: application/json"
    echo "   - Secret: (from your config.yaml)"
    echo ""
    echo "3. Access the application at https://your-domain.com"
    echo ""
    echo "To check server logs:"
    echo "  docker logs $CONTAINER_NAME"
    echo ""
    echo "To stop the server:"
    echo "  docker stop $CONTAINER_NAME"
    echo ""
    echo "To update Manuscript Studio:"
    echo "  Run this script again - it will pull the latest version"
fi
echo ""
echo "========================================="
echo "   Manuscript Studio Installation"
echo "   Script version: $SCRIPT_VERSION"
if [[ "$DEV_MODE" == "1" ]]; then
    echo "   Mode: DEV (using $CONFIG_DIR)"
fi
echo "========================================="
echo ""
log_info "Config file:    $CONFIG_FILE"
log_info "Logs dir:       $CONFIG_DIR/logs (install.log records every run)"
log_info "Repos dir:      $MANUSCRIPT_REPOS_DIR"
log_info "Private dir:    $PRIVATE_DIR"
log_info "Container:      $CONTAINER_NAME"
echo ""
echo "Tools:"
echo "  $SRC_DIR/debug/connect_db.sh        # psql shell against this DB"
echo "  $SRC_DIR/debug/snapshot_db.sh        # whole-database CSV snapshot (taken automatically before changesets)"
echo ""
log_info "Installation complete!"