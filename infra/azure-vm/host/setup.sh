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
#   coturn   The TURN server on UDP 3478, for pairs of browsers with no direct route.
#   nftables One rule that holds each address to its allowance of TURN data.
#
# Other ways to run it print one generated file and change nothing, for the tests and for a
# TURN server on your own computer:
#   setup.sh turn-config | caddy-config | quota-rules | unit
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
# The hour (UTC) the machine restarts itself when a security update needs it to.
HYWT_REBOOT_TIME="${HYWT_REBOOT_TIME:-09:00}"

ROOT=/opt/hywt
ETC=/etc/hywt
PORT=8080
KEPT_RELEASES=3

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
turn_config() {
	need HYWT_HOST; need HYWT_PRIVATE_IP; need HYWT_TURN_SECRET
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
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
no-dtls
no-tcp-relay
no-cli
no-multicast-peers
no-software-attribute
no-rfc5780
no-stun-backward-compatibility
response-origin-only-with-rfc5780
denied-peer-ip=0.0.0.0-255.255.255.255
allowed-peer-ip=${HYWT_PRIVATE_IP}
min-port=${HYWT_TURN_MIN_PORT}
max-port=${HYWT_TURN_MAX_PORT}
user-quota=128
total-quota=8000
stale-nonce=600
log-file=/dev/null
simple-log
no-stdout-log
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

# The room server's systemd unit: its own user, and no way to touch the rest of the machine.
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
PYTHONUNBUFFERED=1
PYTHONDONTWRITEBYTECODE=1
EOF
}

# The machine ----------------------------------------------------------------------------------

healthy() {
	curl --silent --show-error --fail --max-time 3 "http://127.0.0.1:${PORT}/healthz" 2>/dev/null
}

packages() {
	local missing=() package
	for package in caddy coturn nftables python3-venv curl; do
		dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q "install ok installed" \
			|| missing+=("$package")
	done
	[ "${#missing[@]}" -gt 0 ] || return 0
	say "installing ${missing[*]}"
	# A new machine may still be finishing its own first-boot setup, which holds apt's lock.
	command -v cloud-init >/dev/null 2>&1 && cloud-init status --wait >/dev/null 2>&1 || true
	# coturn must not start before its configuration is in place: as packaged it would
	# listen on every address and log who connects.
	systemctl mask coturn.service >/dev/null 2>&1 || true
	export DEBIAN_FRONTEND=noninteractive
	local apt=(apt-get -q -y -o DPkg::Lock::Timeout=300 -o Dpkg::Options::=--force-confold)
	"${apt[@]}" update >/dev/null || "${apt[@]}" update >/dev/null
	"${apt[@]}" install --no-install-recommends "${missing[@]}" >/dev/null
}

machine_settings() {
	# The room server's own user. coturn and Caddy bring theirs.
	id hywt >/dev/null 2>&1 \
		|| useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin hywt
	install -d -m 0755 "$ROOT" "$ROOT/releases" "$ROOT/venvs" "$ETC"

	# Security updates install themselves (Ubuntu's unattended-upgrades). When one needs a
	# restart the machine restarts at a quiet hour, which ends open rooms.
	write /etc/apt/apt.conf.d/52hywt-restart 0644 root:root <<EOF
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "${HYWT_REBOOT_TIME}";
EOF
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

turn_server() {
	local secret="$ETC/turn.secret" changed="" rules=""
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
	install -d -m 0755 /etc/systemd/system/coturn.service.d
	write /etc/systemd/system/coturn.service.d/hywt.conf 0644 root:root changed <<EOF
[Unit]
Requires=hywt-turn-quota.service
After=hywt-turn-quota.service network-online.target
Wants=network-online.target

[Service]
# coturn's own output would name visitors' addresses; it has nowhere to go.
StandardOutput=null
StandardError=null
Restart=always
RestartSec=3
LimitNOFILE=65536
MemoryMax=1G
EOF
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
		systemctl restart coturn.service
		TURN_RESTARTED=yes
	fi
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
		ROOMS_BEFORE="$(healthy | sed -n 's/.*"rooms":\([0-9]*\).*/\1/p' || true)"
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
}

install_everything() {
	[ "$(id -u)" = "0" ] || fail "run as root"
	need HYWT_HOST; need HYWT_ORIGINS
	if [ -z "$HYWT_PRIVATE_IP" ]; then
		HYWT_PRIVATE_IP="$(ip -4 -o route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
	fi
	need HYWT_PRIVATE_IP
	TURN_RESTARTED=no ROOM_RESTARTED=no ROOMS_BEFORE=""
	packages
	machine_settings
	release
	turn_server
	room_server
	proxy
	tidy
	# `server` is the release whose server runs: an earlier one, when this one's is the same.
	say "HYWT_OK tag=${HYWT_TAG} server=${RELEASE##*/} room_server_restarted=${ROOM_RESTARTED}" \
		"rooms_ended=${ROOMS_BEFORE:-0} turn_restarted=${TURN_RESTARTED}"
	say "HYWT_HEALTH $(healthy)"
}

case "${1:-install}" in
	install) install_everything ;;
	turn-config) turn_config ;;
	caddy-config) caddy_config ;;
	quota-rules) quota_rules ;;
	unit) unit ;;
	*) fail "unknown command $1" ;;
esac
