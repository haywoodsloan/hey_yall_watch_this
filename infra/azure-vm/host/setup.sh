#!/bin/bash
# Sets up, or brings up to date, the one virtual machine Hey Y'all Watch This runs on.
#
# deploy.py sends this to the machine through Azure's Run Command with the settings below
# exported ahead of it, and it runs there as root. It is safe to run again: it changes only
# what differs, and restarts only what changed. Nothing here is a secret; the one secret the
# machine holds (the TURN server's) is made on the machine and never leaves it.
#
# What ends up running:
#   caddy    HTTPS on 443 with a certificate it gets and renews itself, passing everything
#            to the room server.
#   hywt     The room server (server/hywt), on 127.0.0.1:8080, as its own user.
#   coturn   The TURN server on UDP 3478, for pairs of browsers with no direct route: coturn's
#            own release, built here from its source (COTURN_VERSION below).
#   nftables One rule that holds each address to its allowance of TURN data.
#   hywt-updates  The restarts security updates need, made while no room is open.
#
# Other ways to run it print one generated file and change nothing, for the tests and for a
# TURN server on your own computer:
#   setup.sh turn-config | caddy-config | quota-rules | unit | turn-unit | turn-version
#            restart-rules | updates-script | updates-unit | updates-timer
# and two are for the tests, which run the machine's own TURN server:
#   setup.sh turn-build <folder>       builds it, as <folder>/bin/turnserver
#   setup.sh turn-check <turnserver>   whether it takes turn-config as written, started for a
#                                      moment on HYWT_PRIVATE_IP and HYWT_TURN_PORT
set -euo pipefail
# `config | write <path> ... <flag>` has to set the flag in this shell, not in a copy of it
# that ends with the pipe; without this a changed file never restarts what reads it.
shopt -s lastpipe

# Settings -------------------------------------------------------------------------------------

# The machine's public name and address, and its address inside Azure's network.
HYWT_HOST="${HYWT_HOST:-}"
HYWT_PUBLIC_IP="${HYWT_PUBLIC_IP:-}"
HYWT_PRIVATE_IP="${HYWT_PRIVATE_IP:-}"
# The origins whose pages may use the server, comma-separated.
HYWT_ORIGINS="${HYWT_ORIGINS:-}"
# The release to run: its name, the base64 of its .tar.gz, and that archive's SHA-256.
HYWT_TAG="${HYWT_TAG:-}"
HYWT_BUNDLE="${HYWT_BUNDLE:-}"
HYWT_BUNDLE_SHA256="${HYWT_BUNDLE_SHA256:-}"
HYWT_MAX_ROOMS="${HYWT_MAX_ROOMS:-64}"
HYWT_MAX_MEMBERS="${HYWT_MAX_MEMBERS:-16}"
# The megabytes a day the room server's own relay sends one address, and everyone together.
HYWT_RELAY_PERSON_MB_PER_DAY="${HYWT_RELAY_PERSON_MB_PER_DAY:-5000}"
HYWT_RELAY_SERVER_MB_PER_DAY="${HYWT_RELAY_SERVER_MB_PER_DAY:-0}"
# The megabytes the TURN server sends one address in a window of so many days; 0 for no limit.
HYWT_TURN_MB="${HYWT_TURN_MB:-15000}"
HYWT_TURN_DAYS="${HYWT_TURN_DAYS:-3}"
# The TURN server's port, and the UDP ports its relays use. No relay port is open to the
# internet: relays only ever talk to each other, on this machine.
HYWT_TURN_PORT="${HYWT_TURN_PORT:-3478}"
HYWT_TURN_MIN_PORT="${HYWT_TURN_MIN_PORT:-49160}"
HYWT_TURN_MAX_PORT="${HYWT_TURN_MAX_PORT:-65535}"
HYWT_TURN_SECRET="${HYWT_TURN_SECRET:-}"
# Security updates install themselves at Ubuntu's own hour (about 06:00 UTC), and the restarts
# they need wait for a moment with no room open: one is looked for at each quarter hour of
# HYWT_UPDATE_HOURS in HYWT_UPDATE_ZONE (as systemd writes a range: 02..07 is 2 AM to 7:45 AM).
# A restart that has waited HYWT_UPDATE_WAIT_DAYS nights goes ahead at HYWT_UPDATE_LATE_TIME
# with rooms open; 0 nights for never. Sloan's choice (2026-12-22): the next night, at 3 AM.
HYWT_UPDATE_ZONE="${HYWT_UPDATE_ZONE:-America/Indiana/Indianapolis}"
HYWT_UPDATE_HOURS="${HYWT_UPDATE_HOURS:-02..07}"
HYWT_UPDATE_WAIT_DAYS="${HYWT_UPDATE_WAIT_DAYS:-1}"
HYWT_UPDATE_LATE_TIME="${HYWT_UPDATE_LATE_TIME:-03:00}"

# The TURN server: coturn's own release, built on the machine from its source. Ubuntu 24.04's
# package (4.6.1) has had no security fix since 24.04 came out, so it is installed only for
# its user and its systemd unit, and its program never runs. To move to a later release,
# change these two lines together and deploy: the machine builds the new one and restarts
# coturn alone. The checksum is of the release's source as git packs it; in any clone of
# COTURN_SOURCE:
#   git archive --format=tar --prefix=coturn-<version>/ refs/tags/<version> | sha256sum
COTURN_VERSION=4.19.2
COTURN_SHA256=2c8de99e83329f30805a48eabc3d0ba2da823034bfd07f298e40fc9c440f0201
COTURN_SOURCE=https://github.com/coturn/coturn.git
# What the build needs that the machine may lack. The libraries coturn then runs with
# (OpenSSL, libevent, libsystemd) are Ubuntu's own, which do get their security updates.
COTURN_BUILD_PACKAGES=(gcc libc6-dev make pkg-config git ca-certificates libssl-dev libevent-dev
	libsystemd-dev)

ROOT=/opt/hywt
ETC=/etc/hywt
PORT=8080
KEPT_RELEASES=3
# Where a built coturn lives: one folder per version and checksum, made once.
COTURN_HOME="$ROOT/coturn/${COTURN_VERSION}-${COTURN_SHA256:0:12}"

say() { printf '%s\n' "$*"; }
fail() { say "HYWT_FAILED $*"; exit 1; }
need() { [ -n "${!1:-}" ] || fail "missing setting $1"; }

# Writes stdin to a file if it differs; says "changed" on the changed-flag variable named.
# write <path> <mode> <owner:group> <flag variable>
write() {
	local path="$1" mode="$2" owner="$3" flag="${4:-}" fresh
	fresh="$(mktemp "${path}.XXXXXX")"
	cat > "$fresh"
	chmod "$mode" "$fresh"
	chown "$owner" "$fresh"
	if [ -f "$path" ] && cmp -s "$fresh" "$path" \
		&& [ "$(stat -c '%a %U:%G' "$path")" = "$(stat -c '%a %U:%G' "$fresh")" ]; then
		rm -f "$fresh"
	else
		mv -f "$fresh" "$path"
		[ -z "$flag" ] || printf -v "$flag" yes
	fi
}

# Generated files ------------------------------------------------------------------------------

# coturn's configuration. The TURN server:
# - answers on UDP only. A network that blocks UDP gets nothing from TURN over TCP that the
#   room server's own relay over HTTPS does not already give it.
# - relays only to this machine's own address, where the only thing listening is another
#   relay. Both browsers of a pair hold a relay and their packets cross from one to the other
#   here, so a pass cannot be used to reach anything on the internet or inside Azure.
# - writes no log at all: every line coturn logs about a session holds its visitor's address.
#   The three log lines come first because coturn reads its file from the top and, until it
#   has read them, would put a complaint about any other line on its output and in a file.
#
# The options are those of COTURN_VERSION. Since 4.6 coturn has turned DTLS, its telnet
# console, the SOFTWARE attribute, RFC 5780 and the oldest STUN off unless asked (`dtls`,
# `cli`, `software-attribute`, `rfc5780`, `stun-backward-compatibility`), and the options
# that used to turn them off are gone or complained about, so none is here. An option coturn
# does not know is skipped with a warning only: turn_accepts refuses a configuration that
# draws one, on the machine and in the tests.
turn_config() {
	need HYWT_HOST; need HYWT_PRIVATE_IP; need HYWT_TURN_SECRET
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
log-file=/dev/null
simple-log
no-stdout-log
listening-ip=${HYWT_PRIVATE_IP}
relay-ip=${HYWT_PRIVATE_IP}
EOF
	# Azure gives the machine a private address and maps the public one onto it.
	if [ -n "$HYWT_PUBLIC_IP" ] && [ "$HYWT_PUBLIC_IP" != "$HYWT_PRIVATE_IP" ]; then
		say "external-ip=${HYWT_PUBLIC_IP}/${HYWT_PRIVATE_IP}"
	fi
	cat <<EOF
listening-port=${HYWT_TURN_PORT}
realm=${HYWT_HOST}
server-name=${HYWT_HOST}
use-auth-secret
static-auth-secret=${HYWT_TURN_SECRET}
fingerprint
no-tcp
no-tls
no-tcp-relay
no-multicast-peers
denied-peer-ip=0.0.0.0-255.255.255.255
allowed-peer-ip=${HYWT_PRIVATE_IP}
min-port=${HYWT_TURN_MIN_PORT}
max-port=${HYWT_TURN_MAX_PORT}
user-quota=128
total-quota=8000
stale-nonce=600
EOF
}

# Caddy's configuration: HTTPS for the machine's name, everything passed to the room server.
caddy_config() {
	need HYWT_HOST
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
{
	# Nothing a visitor does is written down. Caddy's request, error and proxy logs all
	# carry the visitor's address, so everything under "http" is left out; what is left is
	# Caddy starting, stopping and renewing its certificate.
	log {
		exclude http
	}
	servers {
		protocols h1 h2
		timeouts {
			read_header 10s
		}
	}
}

${HYWT_HOST} {
	header Strict-Transport-Security "max-age=31536000"
	reverse_proxy 127.0.0.1:${PORT}
}
EOF
}

# The firewall rule that holds each address to its TURN allowance, as the script that loads
# it. Every byte coturn sends an address is counted in the kernel, under a keyed hash of the
# address rather than the address, and past the allowance the packets are dropped until the
# window that began with that address's first packet ends. The key is made anew each time
# the rule is loaded and is kept nowhere else. Packets between two relays on this machine
# are not counted: only what leaves for the internet is billed.
quota_rules() {
	need HYWT_PRIVATE_IP
	cat <<EOF
#!/bin/sh
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
set -eu
seed="\$(od -An -N4 -tu4 /dev/urandom | tr -d ' \n')"
user="\$(id -u turnserver)"
nft -f - <<RULES
table inet hywt_turn
delete table inet hywt_turn
table inet hywt_turn {
	set spent {
		type mark
		size 262144
		flags dynamic,timeout
		timeout ${HYWT_TURN_DAYS}d
	}
	chain out {
		type filter hook output priority filter; policy accept;
		meta skuid != \$user return
		meta nfproto != ipv4 return
		ip daddr { 127.0.0.0/8, ${HYWT_PRIVATE_IP} } return
		meta mark set jhash ip daddr mod 4294967295 seed \$seed
		add @spent { meta mark quota over ${HYWT_TURN_MB} mbytes } drop
	}
}
RULES
EOF
}

# What is added to the coturn unit Ubuntu's package brings (its user, `Type=notify`): the
# allowance it waits for, nowhere for its output to go, and the program to run, which is the
# one built here and not the package's /usr/bin/turnserver. The program's path names its
# version, so a new version changes this file, and a changed file is what restarts coturn.
turn_unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Requires=hywt-turn-quota.service
After=hywt-turn-quota.service network-online.target
Wants=network-online.target

[Service]
ExecStart=
ExecStart=${COTURN_HOME}/bin/turnserver -c /etc/turnserver.conf --pidfile=
# coturn's own output would name visitors' addresses; it has nowhere to go.
StandardOutput=null
StandardError=null
Restart=always
RestartSec=3
LimitNOFILE=65536
MemoryMax=1G
EOF
}

# Builds the pinned coturn in the folder given and leaves <folder>/out/turnserver. It runs
# as whoever calls it and needs nothing but that folder: on the machine that is a user with
# no rights (turn_release), so nothing in the source is ever run as root.
#
# The source comes from coturn's repository by its release tag and is used only if, packed
# as a tar, it is byte for byte what COTURN_SHA256 names; the build is made from that very
# tar. Only the server is built, and without what this site never uses: no database of any
# kind (a pass is checked against the one shared secret), no Prometheus, no SCTP.
turn_compile() {
	local work="$1" source="coturn-${COTURN_VERSION}"
	local git=(git -c tar.umask=0002 -c core.autocrlf=false -c advice.detachedHead=false)
	export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 HOME="$work"
	cd "$work"
	"${git[@]}" init -q git
	"${git[@]}" -C git fetch -q --depth 1 "$COTURN_SOURCE" "refs/tags/${COTURN_VERSION}" \
		|| fail "coturn ${COTURN_VERSION} could not be fetched"
	"${git[@]}" -C git archive --format=tar --prefix="${source}/" FETCH_HEAD > source.tar
	echo "${COTURN_SHA256}  source.tar" | sha256sum --check --status \
		|| fail "coturn's source does not match its checksum"
	tar -xf source.tar --no-same-owner
	cd "$source"
	# As Ubuntu builds its own packages: optimised, which is also what turns on the
	# compiler's checks of buffer sizes; its other protections are gcc's defaults here.
	if ! CFLAGS="-O2" TURN_NO_SQLITE=1 TURN_NO_PQ=1 TURN_NO_MYSQL=1 TURN_NO_MONGO=1 \
		TURN_NO_HIREDIS=1 TURN_NO_PROMETHEUS=1 TURN_NO_SCTP=1 \
		./configure --prefix=/nonexistent > ../build.log 2>&1 \
		|| ! make -j"$(nproc)" bin/turnserver >> ../build.log 2>&1; then
		tail -n 30 ../build.log
		fail "coturn ${COTURN_VERSION} did not build"
	fi
	# The unit is `Type=notify`: a coturn built without systemd would never say it is up.
	grep -q -- '-DTURN_NO_SYSTEMD' Makefile && fail "coturn was built without systemd"
	bin/turnserver --version 2>/dev/null | grep -q -x -F "$COTURN_VERSION" \
		|| fail "the coturn that was built is not ${COTURN_VERSION}"
	install -d ../out
	install -m 0755 bin/turnserver ../out/turnserver
}

# Makes the pinned coturn at <home>/bin/turnserver, once: a home that is ready is left alone,
# so a deployment that does not change the pin downloads and builds nothing.
# turn_build <home> [user to build as]
turn_build() {
	local home="$1" builder="${2:-}" work
	[ -f "$home/.ready" ] && return 0
	say "building coturn ${COTURN_VERSION}"
	work="$(mktemp -d /var/tmp/hywt-coturn.XXXXXX)"
	local as=()
	if [ -n "$builder" ]; then
		chown "$builder" "$work"
		as=(runuser -u "$builder" --)
	fi
	# The function and what it needs, handed to a shell of its own (the builder's, when one
	# is named), with nothing else of this one's in it.
	"${as[@]}" env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin \
		COTURN_VERSION="$COTURN_VERSION" COTURN_SHA256="$COTURN_SHA256" \
		COTURN_SOURCE="$COTURN_SOURCE" ${https_proxy:+https_proxy="$https_proxy"} \
		${SSL_CERT_FILE:+SSL_CERT_FILE="$SSL_CERT_FILE"} bash -c \
		"set -euo pipefail; $(declare -f say fail turn_compile); turn_compile \"\$1\"" \
		turn-compile "$work" || { rm -rf "$work"; exit 1; }
	rm -rf "$home"
	install -d -m 0755 "$home/bin"
	install -m 0755 "$work/out/turnserver" "$home/bin/turnserver"
	rm -rf "$work"
	touch "$home/.ready"
}

# The room server's systemd unit: its own user, and no way to touch the rest of the machine.
# The one folder it can write, which systemd makes for it, lets open rooms come back after a
# restart.
unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Hey Y'all Watch This room server
After=network-online.target
Wants=network-online.target

[Service]
User=hywt
Group=hywt
WorkingDirectory=${ROOT}/current/server
EnvironmentFile=${ETC}/env
ExecStart=${ROOT}/venv/bin/python -m hywt
Restart=always
RestartSec=2
TimeoutStopSec=10
LimitNOFILE=16384
TasksMax=256
MemoryMax=2G
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
StateDirectory=hywt-rooms
StateDirectoryMode=0700
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
RestrictNamespaces=yes
RestrictRealtime=yes
RestrictSUIDSGID=yes
LockPersonality=yes
MemoryDenyWriteExecute=yes
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
EOF
}

room_environment() {
	need HYWT_HOST
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
HYWT_PORT=${PORT}
HYWT_BIND_ADDRESS=127.0.0.1
HYWT_SITE=0
HYWT_PROXY_HOPS=1
HYWT_ALLOWED_ORIGINS=${HYWT_ORIGINS}
HYWT_STUN_URLS=stun:${HYWT_HOST}:${HYWT_TURN_PORT}
HYWT_TURN_URLS=turn:${HYWT_HOST}:${HYWT_TURN_PORT}?transport=udp
HYWT_TURN_SECRET_FILE=${ETC}/turn.secret
HYWT_MAX_ROOMS=${HYWT_MAX_ROOMS}
HYWT_MAX_MEMBERS=${HYWT_MAX_MEMBERS}
HYWT_RELAY_PERSON_MB_PER_DAY=${HYWT_RELAY_PERSON_MB_PER_DAY}
HYWT_RELAY_SERVER_MB_PER_DAY=${HYWT_RELAY_SERVER_MB_PER_DAY}
HYWT_ROOMS_DIR=/var/lib/hywt-rooms
PYTHONUNBUFFERED=1
PYTHONDONTWRITEBYTECODE=1
EOF
}

# Security updates. The room server keeps its rooms in memory, so restarting it, or the
# machine, interrupts every room until its pages bring it back; restarting the TURN server or
# Caddy drops every pair or socket they carry for a moment. Left to itself Ubuntu does all of that after its nightly install:
# needrestart, which apt runs after every install, restarts each service still running a
# library the install replaced (the room server, after updates to Python, Expat or OpenSSL),
# and unattended-upgrades restarts the machine at a set hour when an update needs it. Both
# are told to leave this machine's own services and the machine alone (machine_settings),
# and hywt-updates makes those restarts instead, while no room is open.

# What needrestart leaves to hywt-updates.
restart_rules() {
	cat <<'EOF'
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
# Restarting the room server interrupts every room, and the TURN server and Caddy drop what
# they carry: hywt-updates restarts them while no room is open.
$nrconf{override_rc}{qr(^hywt\.service$)} = 0;
$nrconf{override_rc}{qr(^coturn\.service$)} = 0;
$nrconf{override_rc}{qr(^caddy\.service$)} = 0;
EOF
}

# Run by hywt-updates.timer. It makes the restarts the updates need, the machine's or else
# those of the services needrestart left to it, once no room is open. A restart that has
# waited WAIT_DAYS nights goes ahead at LATE_TIME with rooms open.
updates_script() {
	cat <<EOF
#!/bin/bash
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
set -uo pipefail
HEALTH=http://127.0.0.1:${PORT}/healthz
# Made when a restart is first found waiting and removed once it is made: its age is the wait.
WAITING=/var/lib/hywt/restart-waiting
REBOOT_REQUIRED=/run/reboot-required
ZONE=${HYWT_UPDATE_ZONE}
WAIT_DAYS=${HYWT_UPDATE_WAIT_DAYS}
LATE_TIME=${HYWT_UPDATE_LATE_TIME/:/}
EOF
	cat <<'EOF'

# Whether no room is open, and none may still come back after a restart. A room server that is
# not running holds none; one that does not answer may hold some. An older one never recovers.
quiet() {
	systemctl is-active --quiet hywt.service || return 0
	curl --silent --fail --max-time 5 "$HEALTH" | python3 -c '
import json, sys
held = json.load(sys.stdin)
open_ = held["rooms"] or held["signal_sockets"] or held["media_sockets"]
sys.exit(1 if open_ or held.get("recovering") else 0)
' 2>/dev/null
}

# Whether the restart has waited WAIT_DAYS nights and it is LATE_TIME. Every look is made
# between the same night hours, so half a day less than the days tells the nights apart.
late() {
	[ "$WAIT_DAYS" -gt 0 ] || return 1
	local waited
	waited=$(( $(date +%s) - $(stat -c %Y "$WAITING") ))
	[ "$waited" -ge $(( WAIT_DAYS * 86400 - 43200 )) ] \
		&& [ "$(TZ="$ZONE" date +%H%M)" -ge "$LATE_TIME" ]
}

# An install under way finishes first: what it needs restarted is known only once it is done.
if systemctl is-active --quiet apt-daily-upgrade.service; then
	exit 0
fi
stale=()
if command -v needrestart >/dev/null; then
	mapfile -t stale < <(needrestart -b 2>/dev/null \
		| sed -n -E 's/^NEEDRESTART-SVC: ((hywt|coturn|caddy)\.service)$/\1/p')
fi
if [ ! -e "$REBOOT_REQUIRED" ] && [ "${#stale[@]}" -eq 0 ]; then
	rm -f "$WAITING"
	exit 0
fi
[ -e "$WAITING" ] || touch "$WAITING"
if quiet; then
	:
elif late; then
	echo "a restart the updates need has waited ${WAIT_DAYS} nights: it goes ahead with rooms open"
else
	echo "a room is open: the restart the updates need waits"
	exit 0
fi
rm -f "$WAITING"
if [ -e "$REBOOT_REQUIRED" ]; then
	echo "the updates need the machine restarted"
	systemctl reboot
else
	echo "the updates need ${#stale[@]} services restarted"
	systemctl restart "${stale[@]}"
fi
EOF
}

updates_unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Make the restarts security updates need while no room is open

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/hywt-updates
EOF
}

updates_timer() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Make the restarts security updates need while no room is open, at night

[Timer]
OnCalendar=*-*-* ${HYWT_UPDATE_HOURS}:00/15:00 ${HYWT_UPDATE_ZONE}
AccuracySec=1min

[Install]
WantedBy=timers.target
EOF
}

# The machine ----------------------------------------------------------------------------------

healthy() {
	curl --silent --show-error --fail --max-time 3 "http://127.0.0.1:${PORT}/healthz" 2>/dev/null
}

# Installs whichever of the packages named the machine lacks; with none lacking, touches nothing.
packages() {
	local missing=() package
	for package in "$@"; do
		dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q "install ok installed" \
			|| missing+=("$package")
	done
	[ "${#missing[@]}" -gt 0 ] || return 0
	say "installing ${missing[*]}"
	# A new machine may still be finishing its own first-boot setup, which holds apt's lock.
	command -v cloud-init >/dev/null 2>&1 && cloud-init status --wait >/dev/null 2>&1 || true
	# coturn must not start before its configuration is in place: as packaged it would
	# listen on every address and log who connects. Only when it is coturn being installed:
	# a mask left on a machine whose coturn runs would keep it from starting after a restart.
	case " ${missing[*]} " in
		*" coturn "*) systemctl mask coturn.service >/dev/null 2>&1 || true ;;
	esac
	# Installing a package never restarts a service here: Ubuntu's needrestart would restart
	# the room server, and end its rooms, if a library it has loaded was updated meanwhile.
	export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
	local apt=(apt-get -q -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold)
	"${apt[@]}" update >/dev/null || "${apt[@]}" update >/dev/null
	"${apt[@]}" install --no-install-recommends "${missing[@]}" >/dev/null
}

machine_settings() {
	# The room server's own user. coturn and Caddy bring theirs.
	id hywt >/dev/null 2>&1 \
		|| useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin hywt
	install -d -m 0755 "$ROOT" "$ROOT/releases" "$ROOT/venvs" "$ETC"

	# Security updates install themselves (Ubuntu's unattended-upgrades), and the restarts they
	# need are made by hywt-updates, while no room is open (restart_rules, updates_script).
	write /etc/apt/apt.conf.d/52hywt-restart 0644 root:root <<EOF
Unattended-Upgrade::Automatic-Reboot "false";
EOF
	[ -f "/usr/share/zoneinfo/${HYWT_UPDATE_ZONE}" ] || fail "no time zone ${HYWT_UPDATE_ZONE}"
	install -d -m 0755 /etc/needrestart/conf.d /var/lib/hywt
	restart_rules | write /etc/needrestart/conf.d/hywt.conf 0644 root:root
	local updates=""
	updates_script | write /usr/local/sbin/hywt-updates 0755 root:root
	updates_unit | write /etc/systemd/system/hywt-updates.service 0644 root:root updates
	updates_timer | write /etc/systemd/system/hywt-updates.timer 0644 root:root updates
	[ -z "$updates" ] || systemctl daemon-reload
	systemctl enable --now hywt-updates.timer >/dev/null 2>&1
	[ -z "$updates" ] || systemctl restart hywt-updates.timer
	# A restart of the machine that unattended-upgrades set for its hour before this is called
	# off: hywt-updates makes it.
	[ ! -e /run/systemd/shutdown/scheduled ] || shutdown -c 2>/dev/null \
		|| say "note: a restart set for later could not be called off"
	# The journal holds the room server's lines (counts, never people) and little else.
	install -d -m 0755 /etc/systemd/journald.conf.d
	local journal=""
	write /etc/systemd/journald.conf.d/hywt.conf 0644 root:root journal <<EOF
[Journal]
SystemMaxUse=200M
MaxRetentionSec=30day
EOF
	[ -z "$journal" ] || systemctl restart systemd-journald.service
	# Relayed streams over TCP (the room server's own relay) keep up better with BBR.
	local tuning=""
	write /etc/sysctl.d/60-hywt.conf 0644 root:root tuning <<EOF
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
net.ipv4.tcp_slow_start_after_idle = 0
EOF
	if [ -n "$tuning" ]; then
		modprobe tcp_bbr 2>/dev/null || true
		sysctl -q -p /etc/sysctl.d/60-hywt.conf 2>/dev/null || say "note: network tuning not applied"
	fi
}

# The machine's coturn: built as a user with no rights, before anything of the running TURN
# server is touched, so a build that fails leaves the one that runs as it was. The build's
# packages are asked for only when there is something to build.
turn_release() {
	[ -f "$COTURN_HOME/.ready" ] && return 0
	packages "${COTURN_BUILD_PACKAGES[@]}"
	install -d -m 0755 "$ROOT/coturn"
	turn_build "$COTURN_HOME" nobody
}

# Whether a TURN server answers a STUN request. turn_answers <address> <port>
turn_answers() {
	python3 - "$1" "$2" <<'EOF'
import os, socket, sys
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as asked:
    asked.settimeout(1)
    request = bytes([0, 1, 0, 0, 0x21, 0x12, 0xA4, 0x42]) + os.urandom(12)
    try:
        asked.sendto(request, (sys.argv[1], int(sys.argv[2])))
        answer = asked.recv(512)
    except OSError:
        sys.exit(1)
sys.exit(0 if answer[:2] == b"\x01\x01" and answer[8:20] == request[8:] else 1)
EOF
}

# Whether the coturn given takes the configuration as it is written here: it is started for
# a few seconds on a spare port with its log on its output, and must answer there and
# complain about no line. coturn only warns about an option it does not know and runs
# without it, so a release that renamed `no-tcp` would otherwise open TCP without a word.
# Nobody can reach the spare port, so what it says here names no visitor.
# turn_accepts <turnserver> <spare port> [user to run it as]
turn_accepts() {
	local binary="$1" port="$2" user="${3:-}" as=() scratch tries answered="" complaints
	"$binary" --version 2>/dev/null | grep -q -x -F "$COTURN_VERSION" \
		|| { say "$binary is not coturn ${COTURN_VERSION}"; return 1; }
	scratch="$(mktemp -d /tmp/hywt-turn-check.XXXXXX)"
	HYWT_TURN_PORT="$port" turn_config \
		| sed -e 's/^log-file=.*/log-file=stdout/' -e '/^simple-log$/d' -e '/^no-stdout-log$/d' \
		> "$scratch/turnserver.conf"
	grep -q -x 'log-file=stdout' "$scratch/turnserver.conf" || fail "the TURN configuration names no log"
	if [ -n "$user" ]; then
		chown -R "$user" "$scratch"
		as=(runuser -u "$user" --)
	fi
	(cd "$scratch" && "${as[@]}" timeout 4 "$binary" -c "$scratch/turnserver.conf" --pidfile= \
		> "$scratch/said" 2>&1 || true) &
	for tries in $(seq 1 15); do
		sleep 0.2
		if turn_answers "$HYWT_PRIVATE_IP" "$port"; then answered=yes; break; fi
	done
	wait
	# Only the option's name is repeated: a line's value may be the secret.
	complaints="$(grep -E 'Bad configuration format|ERROR|[Dd]eprecated|DEPRECATED' "$scratch/said" \
		| sed -e 's/^[^ ]* //' -e 's/=.*//' | sort -u || true)"
	rm -rf "$scratch"
	[ -z "$complaints" ] || { say "coturn ${COTURN_VERSION} says: $complaints"; return 1; }
	[ -n "$answered" ] || { say "coturn ${COTURN_VERSION} did not answer with this configuration"; return 1; }
}

turn_server() {
	local secret="$ETC/turn.secret" changed="" rules="" tries
	local addition=/etc/systemd/system/coturn.service.d/hywt.conf
	turn_release
	if [ ! -s "$secret" ]; then
		(umask 077; od -An -N32 -tx1 /dev/urandom | tr -d ' \n' > "$secret.new"; echo >> "$secret.new")
		mv -f "$secret.new" "$secret"
	fi
	chown root:hywt "$secret"
	chmod 0640 "$secret"
	HYWT_TURN_SECRET="$(head -n 1 "$secret")"
	[ "${#HYWT_TURN_SECRET}" -eq 64 ] || fail "the TURN secret is not 64 characters"

	# The allowance first: coturn does not start without it.
	quota_rules | write /usr/local/sbin/hywt-turn-quota 0755 root:root rules
	write /etc/systemd/system/hywt-turn-quota.service 0644 root:root rules <<EOF
[Unit]
Description=Hold each address to its allowance of TURN data
Before=coturn.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/hywt-turn-quota
ExecStop=/usr/sbin/nft delete table inet hywt_turn

[Install]
WantedBy=multi-user.target
EOF
	# A new coturn or a new configuration is tried beside the running one before it replaces
	# it: one that fails stops the deployment here, with the TURN server as it was.
	if ! turn_config | cmp -s - /etc/turnserver.conf || ! turn_unit | cmp -s - "$addition"; then
		turn_accepts "$COTURN_HOME/bin/turnserver" "$((HYWT_TURN_PORT + 1))" turnserver \
			|| fail "coturn ${COTURN_VERSION} does not take the TURN configuration"
	fi
	install -d -m 0755 /etc/systemd/system/coturn.service.d
	turn_unit | write "$addition" 0644 root:root changed
	turn_config | write /etc/turnserver.conf 0640 root:turnserver changed
	systemctl unmask coturn.service >/dev/null 2>&1 || true
	systemctl daemon-reload
	systemctl enable hywt-turn-quota.service coturn.service >/dev/null 2>&1
	# Loading the rule again forgets what every address has spent, so only when it changed.
	if [ "$HYWT_TURN_MB" = "0" ]; then
		systemctl stop hywt-turn-quota.service 2>/dev/null || true
		write /usr/local/sbin/hywt-turn-quota 0755 root:root <<EOF
#!/bin/sh
# No TURN allowance is set (turn_gb_per_person = 0).
exit 0
EOF
		systemctl start hywt-turn-quota.service
	elif [ -n "$rules" ] || ! nft list table inet hywt_turn >/dev/null 2>&1; then
		systemctl restart hywt-turn-quota.service
	fi
	if [ -n "$changed" ] || ! systemctl is-active --quiet coturn.service; then
		systemctl restart coturn.service || fail "the TURN server did not start"
		TURN_RESTARTED=yes
	fi
	for tries in $(seq 1 10); do
		turn_answers "$HYWT_PRIVATE_IP" "$HYWT_TURN_PORT" && return 0
		sleep 1
	done
	fail "the TURN server does not answer"
}

proxy() {
	local changed=""
	caddy_config | write /etc/caddy/Caddyfile 0644 root:root changed
	caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
		|| fail "Caddy does not accept its configuration"
	systemctl enable caddy.service >/dev/null 2>&1
	if ! systemctl is-active --quiet caddy.service; then
		systemctl restart caddy.service
	elif [ -n "$changed" ]; then
		# A reload keeps every open connection.
		systemctl reload caddy.service || systemctl restart caddy.service
	fi
}

# Chooses the release to run, as RELEASE: the one just unpacked, or the one running now when
# the two hold the same server, file for file. Releases are named for commits and most
# commits leave the server alone, so this is what lets a deployment of those (a change to
# the page, say) restart nothing and end no rooms. The copy just unpacked is then removed.
choose_release() {
	local fresh="$1" running
	running="$(readlink "$ROOT/current" 2>/dev/null || true)"
	RELEASE="$fresh"
	if [ -z "$running" ] || [ "$running" = "$fresh" ] || [ ! -f "$running/.ready" ]; then
		return 0
	fi
	diff -r -q "$running/server" "$fresh/server" >/dev/null 2>&1 || return 0
	rm -rf "$fresh"
	RELEASE="$running"
}

# Unpacks the release and the Python packages it needs; prints nothing on success.
release() {
	need HYWT_TAG; need HYWT_BUNDLE; need HYWT_BUNDLE_SHA256
	case "$HYWT_TAG" in *[!A-Za-z0-9._-]* | "") fail "the release name has odd characters" ;; esac
	local target="$ROOT/releases/$HYWT_TAG" archive
	if [ ! -f "$target/.ready" ]; then
		archive="$(mktemp /tmp/hywt-release.XXXXXX)"
		base64 -d "$HYWT_BUNDLE" > "$archive" || fail "the release did not arrive whole"
		echo "${HYWT_BUNDLE_SHA256}  ${archive}" | sha256sum --check --status \
			|| fail "the release does not match its checksum"
		rm -rf "$target"
		install -d -m 0755 "$target"
		tar -xzf "$archive" -C "$target" --no-same-owner
		rm -f "$archive"
		[ -f "$target/server/hywt/__main__.py" ] || fail "the release holds no server"
		chmod -R a+rX,go-w "$target"
		touch "$target/.ready"
	fi
	choose_release "$target"
	# One set of packages per requirements file, made once and reused by later releases.
	local wanted venv
	wanted="$(sha256sum "$RELEASE/server/requirements.txt" | cut -c1-16)"
	venv="$ROOT/venvs/$wanted"
	if [ ! -f "$venv/.ready" ]; then
		rm -rf "$venv"
		python3 -m venv "$venv"
		"$venv/bin/pip" install --quiet --disable-pip-version-check --no-cache-dir \
			--require-hashes -r "$RELEASE/server/requirements.txt" \
			|| fail "the server's Python packages could not be installed"
		touch "$venv/.ready"
	fi
	VENV="$venv"
}

# How many open rooms a restart of the room server now ends: all but those it can bring back.
# None when it does not answer. A release from before rooms came back does not say which it can.
rooms_lost() {
	local health rooms recoverable
	health="$(healthy || true)"
	rooms="$(sed -n 's/.*"rooms":\([0-9]*\).*/\1/p' <<<"$health")"
	recoverable="$(sed -n 's/.*"recoverable":\([0-9]*\).*/\1/p' <<<"$health")"
	echo "$((${rooms:-0} - ${recoverable:-0}))"
}

room_server() {
	local changed="" before
	before="$(readlink "$ROOT/current" 2>/dev/null || true)"
	unit | write /etc/systemd/system/hywt.service 0644 root:root changed
	room_environment | write "$ETC/env" 0644 root:root changed
	[ "$before" = "$RELEASE" ] || changed=yes
	[ "$(readlink "$ROOT/venv" 2>/dev/null || true)" = "$VENV" ] || changed=yes
	ln -sfn "$RELEASE" "$ROOT/current"
	ln -sfn "$VENV" "$ROOT/venv"
	systemctl daemon-reload
	systemctl enable hywt.service >/dev/null 2>&1
	if [ -n "$changed" ] || ! systemctl is-active --quiet hywt.service; then
		ROOMS_ENDED="$(rooms_lost)"
		systemctl restart hywt.service
		ROOM_RESTARTED=yes
	fi
	local tries
	for tries in $(seq 1 30); do
		healthy >/dev/null && return 0
		sleep 1
	done
	# The new release does not answer: go back to the one that did.
	if [ -n "$before" ] && [ "$before" != "$RELEASE" ] && [ -d "$before" ]; then
		ln -sfn "$before" "$ROOT/current"
		systemctl restart hywt.service
		fail "the new release did not start; the one before it is running again"
	fi
	fail "the room server did not start"
}

tidy() {
	# Old releases and package sets go, newest kept.
	local kept
	kept="$(readlink "$ROOT/current")"
	ls -1dt "$ROOT"/releases/*/ 2>/dev/null | sed 's:/$::' | tail -n "+$((KEPT_RELEASES + 1))" \
		| while read -r old; do [ "$old" = "$kept" ] || rm -rf "$old"; done
	kept="$(readlink "$ROOT/venv")"
	ls -1dt "$ROOT"/venvs/*/ 2>/dev/null | sed 's:/$::' | tail -n +3 \
		| while read -r old; do [ "$old" = "$kept" ] || rm -rf "$old"; done
	# And builds of coturn: the one that runs and the one before it, to go back to.
	ls -1dt "$ROOT"/coturn/*/ 2>/dev/null | sed 's:/$::' | tail -n +3 \
		| while read -r old; do [ "$old" = "$COTURN_HOME" ] || rm -rf "$old"; done
}

install_everything() {
	[ "$(id -u)" = "0" ] || fail "run as root"
	need HYWT_HOST; need HYWT_ORIGINS
	if [ -z "$HYWT_PRIVATE_IP" ]; then
		HYWT_PRIVATE_IP="$(ip -4 -o route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
	fi
	need HYWT_PRIVATE_IP
	TURN_RESTARTED=no ROOM_RESTARTED=no ROOMS_ENDED=0
	packages caddy coturn nftables python3-venv curl
	machine_settings
	release
	turn_server
	room_server
	proxy
	tidy
	# `server` is the release whose server runs: an earlier one, when this one's is the same.
	say "HYWT_OK tag=${HYWT_TAG} server=${RELEASE##*/} room_server_restarted=${ROOM_RESTARTED}" \
		"rooms_ended=${ROOMS_ENDED} turn_restarted=${TURN_RESTARTED} coturn=${COTURN_VERSION}"
	say "HYWT_HEALTH $(healthy)"
}

case "${1:-install}" in
	install) install_everything ;;
	turn-config) turn_config ;;
	caddy-config) caddy_config ;;
	quota-rules) quota_rules ;;
	unit) unit ;;
	turn-unit) turn_unit ;;
	turn-version) say "$COTURN_VERSION" ;;
	restart-rules) restart_rules ;;
	updates-script) updates_script ;;
	updates-unit) updates_unit ;;
	updates-timer) updates_timer ;;
	turn-check)
		[ -n "${2:-}" ] || fail "turn-check needs the turnserver to check"
		turn_accepts "$2" "$HYWT_TURN_PORT" || fail "the TURN configuration is not taken"
		say "coturn ${COTURN_VERSION} takes the TURN configuration"
		;;
	turn-build)
		[ -n "${2:-}" ] || fail "turn-build needs a folder"
		# The folder is emptied before it is filled, so it has to be the build's own.
		[ -f "$2/.ready" ] || [ -z "$(ls -A "$2" 2>/dev/null)" ] \
			|| fail "turn-build needs a new or empty folder"
		install -d "$2"
		turn_build "$(cd "$2" && pwd)"
		say "$(cd "$2" && pwd)/bin/turnserver"
		;;
	*) fail "unknown command $1" ;;
esac
