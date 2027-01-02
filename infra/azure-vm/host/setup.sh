#!/bin/bash
# Sets up, or brings up to date, the one virtual machine Hey Y'all Watch This runs on.
#
# deploy.py and release.py send this to the machine through Azure's Run Command with the
# settings below exported ahead of it, and it runs there as root. It is safe to run again: it
# changes only what differs, and restarts only what changed. Nothing in this file is a secret.
# The machine holds two: the TURN server's is made on the machine and never leaves it, and the
# key that posts feedback on GitHub comes from the repository's secrets with each release.
#
# What ends up running:
#   caddy    HTTPS on 443 with a certificate it gets and renews itself, passing everything
#            to the room server.
#   hywt     The room server (server/hywt), on 127.0.0.1:8080, as its own user.
#   coturn   The TURN server on UDP 3478, for pairs of browsers with no direct route: coturn's
#            own release, built here from its source.
#   nftables The rules that hold each address to its allowance of relayed data.
#   hywt-spent  Tells the room server who has had that allowance.
#   hywt-updates  The restarts security updates need, made while no room is open.
#   hywt-turn-update  A nightly look for a later coturn, which it builds and tries.
#
# Other ways to run it print one generated file and change nothing, for the tests and for a
# TURN server on your own computer:
#   setup.sh turn-config | caddy-config | quota-rules | spent-script | spent-unit | unit
#            turn-unit | turn-version | restart-rules | updates-script | updates-unit
#            updates-timer | turn-update-script | turn-update-unit | turn-update-timer
# and three are for the tests, which run the machine's own TURN server:
#   setup.sh turn-newest               coturn's newest release and its checksum, which
#                                      HYWT_COTURN gives the other two in place of the pin
#   setup.sh turn-build <folder>       builds it, as <folder>/bin/turnserver
#   setup.sh turn-check <turnserver>   whether it can be the machine's, started for a moment
#                                      on HYWT_PRIVATE_IP and HYWT_TURN_PORT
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
# "yes" puts a release off, before it touches the room server, when that server would have to
# restart while a room is open.
HYWT_KEEP_ROOMS="${HYWT_KEEP_ROOMS:-}"
HYWT_MAX_ROOMS="${HYWT_MAX_ROOMS:-64}"
HYWT_MAX_MEMBERS="${HYWT_MAX_MEMBERS:-16}"
# The megabytes one address is relayed in three days, by the TURN server and the room server's
# own relay together, and the megabytes a day that relay sends everyone; 0 for no limit.
HYWT_RELAY_PERSON_MB="${HYWT_RELAY_PERSON_MB:-15000}"
HYWT_RELAY_SERVER_MB_PER_DAY="${HYWT_RELAY_SERVER_MB_PER_DAY:-0}"
# The GitHub App that posts feedback (server/hywt/feedback.py): its id and its private key. The
# machine keeps them when they're sent, and goes on with the ones it has when they aren't.
HYWT_FEEDBACK_APP="${HYWT_FEEDBACK_APP:-}"
HYWT_FEEDBACK_KEY="${HYWT_FEEDBACK_KEY:-}"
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
# its user and its systemd unit, and its program never runs.
#
# These two lines are the release a new machine starts with, and the oldest one any machine
# runs. `setup.sh turn-newest` prints both for coturn's newest release. The checksum is of the
# release's source as git packs it.
COTURN_VERSION=4.19.2
COTURN_SHA256=2c8de99e83329f30805a48eabc3d0ba2da823034bfd07f298e40fc9c440f0201
COTURN_SOURCE=https://github.com/coturn/coturn.git
# Later releases install themselves (hywt-turn-update): one is looked for each night at
# HYWT_COTURN_TIME in HYWT_UPDATE_ZONE, before hywt-updates makes the night's restarts, and
# taken once it has been out for HYWT_COTURN_WAIT_DAYS nights. coturn often mends a release
# within days (4.13.0, 4.17.0, 4.17.1, and 4.19.1 were each replaced in under three), and no
# distributor looks at one before it gets here. "no" holds the machine to the release above.
HYWT_COTURN_UPDATES="${HYWT_COTURN_UPDATES:-yes}"
HYWT_COTURN_TIME="${HYWT_COTURN_TIME:-01:00}"
HYWT_COTURN_WAIT_DAYS="${HYWT_COTURN_WAIT_DAYS:-3}"
# "<version> <checksum>" in place of the two lines above, as turn-newest prints it.
if [ -n "${HYWT_COTURN:-}" ]; then
	COTURN_VERSION="${HYWT_COTURN%% *}"
	COTURN_SHA256="${HYWT_COTURN##* }"
fi
# What the build needs that the machine may lack. The libraries coturn then runs with
# (OpenSSL, libevent, libsystemd) are Ubuntu's own, which do get their security updates.
COTURN_BUILD_PACKAGES=(gcc libc6-dev make pkg-config git ca-certificates libssl-dev libevent-dev
	libsystemd-dev)

ROOT=/opt/hywt
ETC=/etc/hywt
PORT=8080
HEALTH="http://127.0.0.1:${PORT}/healthz"
# What only Terraform knows (host_settings in outputs.tf). deploy.py sends it and the machine
# keeps it, so that release.py, which has no Terraform, does not have to.
KEPT_SETTINGS=(HYWT_HOST HYWT_PUBLIC_IP HYWT_PRIVATE_IP HYWT_ORIGINS HYWT_MAX_ROOMS
	HYWT_MAX_MEMBERS HYWT_RELAY_PERSON_MB HYWT_RELAY_SERVER_MB_PER_DAY)
KEPT_RELEASES=3
# What the nightly updates remember from one night to the next.
STATE=/var/lib/hywt
# Where a built coturn lives: one folder per version and checksum, made once. The link
# $ROOT/coturn-current names the one that runs, and $ROOT/coturn-next, when there is one, a
# later one that is built, tried, and waiting for hywt-updates to switch to it.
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

# Points a link at a folder in one step, so that it always names one. link <folder> <link>
link() {
	ln -sfn "$1" "$2.new"
	mv -fT "$2.new" "$2"
}

# Whether one version is later than another. later <version> <than>
later() {
	[ "$1" != "$2" ] && [ "$(printf '%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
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

# The firewall rules that hold each address to its allowance of relayed data, as the script that
# loads them. Every byte coturn and Caddy send an address is counted in the kernel, as one
# amount, until the three days that began with that address's first packet end. Past the
# allowance:
# - coturn's packets are dropped, but for its answers to STUN. Those find a page its direct
#   routes, which cost nothing, and go on at a rate that costs next to nothing.
# - Caddy's are not, since they also carry a room's messages. The room server stops relaying
#   instead, once hywt-spent names the address.
#
# An address is known only by a keyed hash. The key is made once after each start of the
# machine and kept in memory, where the room server reads it to make the same hash (`mark` in
# server/hywt/visitors.py). Not counted: packets between two relays on this machine, since only
# what leaves for the internet is billed, and the answer to a TCP handshake, which anyone can
# ask for in someone else's name.
quota_rules() {
	need HYWT_PRIVATE_IP
	if [ "$HYWT_RELAY_PERSON_MB" = 0 ]; then
		printf '%s\n' '#!/bin/sh' '# No allowance is set (relay_gb_per_person = 0).'
		return 0
	fi
	cat <<EOF
#!/bin/sh
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
set -eu
[ -s /run/hywt/seed ] || od -An -N4 -tu4 /dev/urandom | tr -d ' ' > /run/hywt/seed
seed="\$(cat /run/hywt/seed)"
turn="\$(id -u turnserver)"
proxy="\$(id -u caddy)"
nft -f - <<RULES
table inet hywt_turn
delete table inet hywt_turn
table inet hywt_turn {
	set spent {
		type mark
		size 262144
		flags dynamic,timeout
		timeout 3d
	}
	set answered {
		type mark
		size 65536
		flags dynamic,timeout
		timeout 1m
	}
	chain out {
		type filter hook output priority filter; policy accept;
		meta nfproto != ipv4 return
		ip daddr { 127.0.0.0/8, ${HYWT_PRIVATE_IP} } return
		tcp flags syn return
		meta skuid { \$turn, \$proxy } jump count
	}
	chain count {
		meta mark set jhash ip daddr mod 4294967295 seed \$seed
		add @spent { meta mark quota over $((HYWT_RELAY_PERSON_MB * 1000000)) bytes } goto past
	}
	chain past {
		meta skuid \$proxy return
		# A STUN answer, by the two bytes it starts with.
		meta l4proto udp @th,64,16 0x0101 add @answered { meta mark limit rate 10/second burst 100 packets } accept
		drop
	}
}
RULES
EOF
}

# Tells the room server who has had their allowance: every few seconds it lists, in a file only
# the room server may read, the hashes of the addresses the firewall counted past it. A list
# that is no longer written soon counts for nothing there (server/hywt/spent.py).
spent_script() {
	cat <<'EOF'
#!/bin/bash
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
set -uo pipefail
told=/run/hywt/spent
while true; do
	nft list set inet hywt_turn spent | awk -v RS=, '
		BEGIN { unit["bytes"] = 1; unit["kbytes"] = 1024; unit["mbytes"] = 1048576 }
		{
			mark = ""; most = used = 0
			for (i = 1; i <= NF; i++) {
				if ($i ~ /^0x/) mark = substr($i, 3)
				if ($i == "over") most = $(i + 1) * unit[$(i + 2)]
				if ($i == "used") used = $(i + 1) * unit[$(i + 2)]
			}
			if (mark != "" && used >= most) print mark
		}' > "$told.new" && mv -f "$told.new" "$told"
	sleep 5
done
EOF
}

spent_unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Tell the room server who has had their allowance of relayed data
Requires=hywt-turn-quota.service
After=hywt-turn-quota.service

[Service]
# As root, which reading the firewall takes, with no other right of root's.
Group=hywt
UMask=0027
ExecStart=/usr/local/sbin/hywt-spent
Restart=always
RestartSec=5
CapabilityBoundingSet=CAP_NET_ADMIN
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/run/hywt
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes

[Install]
WantedBy=multi-user.target
EOF
}

# What is added to the coturn unit Ubuntu's package brings (its user, `Type=notify`): the
# allowance it waits for, nowhere for its output to go, and the program to run, which is the
# one built here and not the package's /usr/bin/turnserver.
turn_unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Requires=hywt-turn-quota.service
After=hywt-turn-quota.service network-online.target
Wants=network-online.target

[Service]
ExecStart=
ExecStart=${ROOT}/coturn-current/bin/turnserver -c /etc/turnserver.conf --pidfile=
# coturn's own output would name visitors' addresses; it has nowhere to go.
StandardOutput=null
StandardError=null
Restart=always
RestartSec=3
LimitNOFILE=65536
MemoryMax=1G
EOF
}

# Building coturn. The functions from here to turn_compile work in the folder they are given and
# need nothing else. On the machine they run as a user with no rights (turn_apart), so nothing
# in coturn's source is ever run as root.

# git with only the settings that a checksum of what it packs depends on.
turn_git() {
	GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \
		git -c tar.umask=0002 -c core.autocrlf=false -c advice.detachedHead=false "$@"
}

# Prints the version of coturn's newest release. Other tags (`docker/4.19.2-r0`) are not
# releases, nor is one with letters in it.
turn_newest() {
	local newest
	newest="$(turn_git ls-remote --tags --refs "$COTURN_SOURCE" \
		| sed -n -E 's:^.*\trefs/tags/([0-9]+(\.[0-9]+){2,3})$:\1:p' | sort -V | tail -n 1)"
	[ -n "$newest" ] || return 1
	say "$newest"
}

# Fetches COTURN_VERSION's source by its release tag and packs it as <folder>/source.tar.
turn_fetch() {
	turn_git init -q "$1/git"
	turn_git -C "$1/git" fetch -q --depth 1 "$COTURN_SOURCE" "refs/tags/${COTURN_VERSION}" \
		|| fail "coturn ${COTURN_VERSION} could not be fetched"
	turn_git -C "$1/git" archive --format=tar --prefix="coturn-${COTURN_VERSION}/" FETCH_HEAD \
		> "$1/source.tar"
}

# Prints the checksum of COTURN_VERSION's source.
turn_checksum() {
	turn_fetch "$1"
	sha256sum < "$1/source.tar" | cut -d ' ' -f 1
}

# Builds coturn and leaves <folder>/out/turnserver. The source is used only if, packed as a
# tar, it is byte for byte what COTURN_SHA256 names, and the build is made from that very tar.
# Only the server is built, and without what this site never uses: no database of any kind (a
# pass is checked against the one shared secret), no Prometheus, no SCTP.
turn_compile() {
	local work="$1"
	turn_fetch "$work"
	cd "$work"
	echo "${COTURN_SHA256}  source.tar" | sha256sum --check --status \
		|| fail "coturn's source does not match its checksum"
	tar -xf source.tar --no-same-owner
	cd "coturn-${COTURN_VERSION}"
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

# Runs one of the functions above on a folder, in a shell of its own that has those functions
# and coturn's settings and nothing else of this one's: the named user's shell, when one is
# named. turn_apart <function> <folder> [user]
turn_apart() {
	local as=()
	if [ -n "${3:-}" ]; then
		chown "$3" "$2"
		as=(runuser -u "$3" --)
	fi
	"${as[@]}" env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME="$2" \
		COTURN_VERSION="$COTURN_VERSION" COTURN_SHA256="$COTURN_SHA256" \
		COTURN_SOURCE="$COTURN_SOURCE" ${https_proxy:+https_proxy="$https_proxy"} \
		${SSL_CERT_FILE:+SSL_CERT_FILE="$SSL_CERT_FILE"} bash -c \
		"set -euo pipefail; cd \"\$1\"
		$(declare -f say fail turn_git turn_newest turn_fetch turn_checksum turn_compile)
		$1 \"\$1\"" "$1" "$2"
}

# Makes coturn at <home>/bin/turnserver, once: a home that is ready is left alone, so a
# deployment that changes nothing about coturn downloads and builds nothing.
# turn_build <home> [user to build as]
turn_build() {
	local home="$1" work
	[ -f "$home/.ready" ] && return 0
	say "building coturn ${COTURN_VERSION}"
	work="$(mktemp -d /var/tmp/hywt-coturn.XXXXXX)"
	turn_apart turn_compile "$work" "${2:-}" || { rm -rf "$work"; exit 1; }
	rm -rf "$home"
	install -d -m 0755 "$home/bin"
	install -m 0755 "$work/out/turnserver" "$home/bin/turnserver"
	rm -rf "$work"
	touch "$home/.ready"
}

# The room server's systemd unit: its own user, and no way to touch the rest of the machine.
unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Hey Y'all Watch This room server
After=network-online.target hywt-turn-quota.service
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
HYWT_RELAY_PERSON_MB=${HYWT_RELAY_PERSON_MB}
HYWT_RELAY_SERVER_MB_PER_DAY=${HYWT_RELAY_SERVER_MB_PER_DAY}
HYWT_SPENT_DIR=/run/hywt
HYWT_FEEDBACK_KEY_FILE=${ETC}/feedback.key
PYTHONUNBUFFERED=1
PYTHONDONTWRITEBYTECODE=1
EOF
}

# Security updates. The room server keeps its rooms in memory, so restarting it, or the
# machine, ends every room; restarting the TURN server or Caddy drops every pair or socket
# they carry for a moment. Left to itself Ubuntu does all of that after its nightly install:
# needrestart, which apt runs after every install, restarts each service still running a
# library the install replaced (the room server, after updates to Python, Expat or OpenSSL),
# and unattended-upgrades restarts the machine at a set hour when an update needs it. Both
# are told to leave this machine's own services and the machine alone (machine_settings),
# and hywt-updates makes those restarts instead, while no room is open.

# What needrestart leaves to hywt-updates.
restart_rules() {
	cat <<'EOF'
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
# Restarting the room server ends every room, and the TURN server and Caddy drop what they
# carry: hywt-updates restarts them while no room is open.
$nrconf{override_rc}{qr(^hywt\.service$)} = 0;
$nrconf{override_rc}{qr(^coturn\.service$)} = 0;
$nrconf{override_rc}{qr(^caddy\.service$)} = 0;
EOF
}

# Whether no room is open. A room server that is not running holds none; one that does not
# answer may hold some.
quiet() {
	systemctl is-active --quiet hywt.service || return 0
	curl --silent --fail --max-time 5 "$HEALTH" | python3 -c '
import json, sys
held = json.load(sys.stdin)
sys.exit(0 if held["rooms"] == held["signal_sockets"] == held["media_sockets"] == 0 else 1)
' 2>/dev/null
}

# Run by hywt-updates.timer. It makes the restarts the updates need, the machine's or else
# those of the services needrestart left to it, once no room is open, and has coturn's restart
# take it to a later release that is ready (turn_switch). A restart that has waited WAIT_DAYS
# nights goes ahead at LATE_TIME with rooms open.
updates_script() {
	cat <<EOF
#!/bin/bash
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
set -uo pipefail
HEALTH=${HEALTH}
# Made when a restart is first found waiting and removed once it is made: its age is the wait.
WAITING=${STATE}/restart-waiting
REBOOT_REQUIRED=/run/reboot-required
# There while a later coturn is ready to run.
COTURN_NEXT=${ROOT}/coturn-next
ZONE=${HYWT_UPDATE_ZONE}
WAIT_DAYS=${HYWT_UPDATE_WAIT_DAYS}
LATE_TIME=${HYWT_UPDATE_LATE_TIME/:/}

$(declare -f quiet)
EOF
	cat <<'EOF'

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
if [ ! -e "$REBOOT_REQUIRED" ] && [ ! -L "$COTURN_NEXT" ] && [ "${#stale[@]}" -eq 0 ]; then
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
if [ -L "$COTURN_NEXT" ]; then
	# This restarts coturn whether or not the later release turns out to work.
	hywt-turn-update switch
	for service in "${!stale[@]}"; do
		[ "${stale[$service]}" != coturn.service ] || unset "stale[$service]"
	done
fi
if [ -e "$REBOOT_REQUIRED" ]; then
	echo "the updates need the machine restarted"
	systemctl reboot
elif [ "${#stale[@]}" -gt 0 ]; then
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

# Run by hywt-turn-update.timer (`find`) and by hywt-updates (`switch`), with this script's own
# functions. What goes wrong is kept in STATE/coturn-problem, which the next deployment prints.
turn_update_script() {
	need HYWT_PRIVATE_IP
	cat <<EOF
#!/bin/bash
# Written by infra/azure-vm/host/setup.sh, which explains the functions here. The next
# deployment overwrites changes made here.
set -euo pipefail
ROOT=${ROOT}
STATE=${STATE}
HYWT_PRIVATE_IP=${HYWT_PRIVATE_IP}
HYWT_TURN_PORT=${HYWT_TURN_PORT}
HYWT_COTURN_WAIT_DAYS=${HYWT_COTURN_WAIT_DAYS}
COTURN_SOURCE=${COTURN_SOURCE}
COTURN_VERSION=""
COTURN_SHA256=""
COTURN_BUILD_PACKAGES=(${COTURN_BUILD_PACKAGES[*]})
EOF
	declare -f say fail link later packages turn_git turn_newest turn_fetch turn_checksum \
		turn_compile turn_apart turn_build turn_answers turn_relays turn_accepts turn_up \
		turn_tidy turn_lock turn_find turn_switch
	cat <<'EOF'
case "${1:-}" in find | switch) ;; *) fail "hywt-turn-update takes find or switch" ;; esac
turn_lock
# In a shell of its own, so that whatever stops it is written down. Not in an `if` or before a
# `||`: bash would then carry on past a command that fails inside it.
set +e
said="$(set -e; "turn_$1" 2>&1)"
stopped=$?
set -e
[ -z "$said" ] || say "$said"
if [ "$stopped" -eq 0 ]; then
	rm -f "$STATE/coturn-problem"
else
	tail -n 1 <<< "$said" | sed -e 's/^HYWT_FAILED //' > "$STATE/coturn-problem"
fi
exit "$stopped"
EOF
}

turn_update_unit() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Look for a later coturn, build it, and try it
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/hywt-turn-update find
TimeoutStartSec=30min
# A room may be open while it builds: it takes only what nothing else on the machine wants.
CPUWeight=idle
IOSchedulingClass=idle
EOF
}

turn_update_timer() {
	cat <<EOF
# Written by infra/azure-vm/host/setup.sh. The next deployment overwrites changes made here.
[Unit]
Description=Look for a later coturn each night, before the night's restarts

[Timer]
OnCalendar=*-*-* ${HYWT_COTURN_TIME}:00 ${HYWT_UPDATE_ZONE}
AccuracySec=1min

[Install]
WantedBy=timers.target
EOF
}

# The machine ----------------------------------------------------------------------------------

healthy() {
	curl --silent --show-error --fail --max-time 3 "$HEALTH" 2>/dev/null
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
	install -d -m 0755 /etc/needrestart/conf.d "$STATE"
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
# packages are asked for only when there is something to build. A machine that has moved on to a
# later release by itself keeps that one.
turn_release() {
	local running version
	running="$(readlink "$ROOT/coturn-current" 2>/dev/null || true)"
	version="${running##*/}"
	version="${version%%-*}"
	if [ "$HYWT_COTURN_UPDATES" = "yes" ] && [ -f "$running/.ready" ] \
		&& later "$version" "$COTURN_VERSION"; then
		COTURN_VERSION="$version"
		COTURN_HOME="$running"
	fi
	[ -f "$COTURN_HOME/.ready" ] && return 0
	packages "${COTURN_BUILD_PACKAGES[@]}"
	install -d -m 0755 "$ROOT/coturn"
	turn_build "$COTURN_HOME" nobody
}

# One at a time: a deployment, the look for a later coturn, and the switch to it.
turn_lock() {
	exec 9> "$STATE/coturn.lock"
	flock -w 1800 9 || fail "another update of coturn does not end"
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

# Whether a TURN server does what the site needs and nothing more, asked as two visitors would:
# it gives a relay for a pass made from its secret and for nothing else, carries data from one
# relay to another, refuses every address but its own, and does not listen on TCP. Prints what
# is wrong. Only answers on this machine are waited for, and nothing is sent anywhere else.
# turn_relays <address> <port> <configuration, for the secret>
turn_relays() {
	python3 - "$1" "$2" "$3" <<'EOF'
import base64, hashlib, hmac, os, socket, struct, sys, time

PLACE = (sys.argv[1], int(sys.argv[2]))
with open(sys.argv[3], encoding="ascii") as lines:
    SECRET = next(line[19:].strip() for line in lines if line.startswith("static-auth-secret="))
MAGIC = bytes([0x21, 0x12, 0xA4, 0x42])
ALLOCATE, PERMIT, SEND, DATA = 0x0003, 0x0008, 0x0016, 0x0017
DONE, REFUSED = 0x0100, 0x0110
USER, INTEGRITY, ERROR, PEER, CONTENT, REALM, NONCE, RELAYED, TRANSPORT = (
    0x0006, 0x0008, 0x0009, 0x0012, 0x0013, 0x0014, 0x0015, 0x0016, 0x0019)


def wrong(what):
    print(what)
    sys.exit(1)


def crossed(address, port):
    mixed = bytes(a ^ b for a, b in zip(socket.inet_aton(address), MAGIC))
    return struct.pack("!HH", 1, port ^ 0x2112) + mixed


class Visitor:
    def __init__(self, secret):
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.socket.settimeout(2)
        self.socket.connect(PLACE)
        self.name = f"{int(time.time()) + 600}:check".encode()
        self.password = base64.b64encode(
            hmac.new(secret.encode(), self.name, hashlib.sha1).digest())
        self.realm = self.nonce = b""

    def say(self, kind, *parts, signed=True):
        parts = list(parts)
        signed = signed and self.nonce
        if signed:
            parts += [(USER, self.name), (REALM, self.realm), (NONCE, self.nonce)]
        body = b"".join(struct.pack("!HH", which, len(value)) + value + bytes(-len(value) % 4)
                        for which, value in parts)
        mark = os.urandom(12)
        if signed:
            key = hashlib.md5(b":".join((self.name, self.realm, self.password))).digest()
            head = struct.pack("!HH", kind, len(body) + 24) + MAGIC + mark
            body += struct.pack("!HH", INTEGRITY, 20) + hmac.new(
                key, head + body, hashlib.sha1).digest()
        self.socket.send(struct.pack("!HH", kind, len(body)) + MAGIC + mark + body)
        return mark

    def hear(self, mark=None):
        while True:
            try:
                heard = self.socket.recv(2048)
            except OSError:
                return 0, {}
            if mark is None or heard[8:20] == mark:
                break
        parts, at = {}, 20
        while at + 4 <= len(heard):
            which, size = struct.unpack_from("!HH", heard, at)
            parts.setdefault(which, heard[at + 4:at + 4 + size])
            at += 4 + size + (-size % 4)
        return struct.unpack_from("!H", heard)[0], parts

    def ask(self, kind, *parts):
        return self.hear(self.say(kind, *parts))

    def allocate(self):
        udp = (TRANSPORT, bytes([17, 0, 0, 0]))
        kind, parts = self.ask(ALLOCATE, udp)
        if kind != ALLOCATE | REFUSED or REALM not in parts or NONCE not in parts:
            wrong("it does not ask for a pass")
        self.realm, self.nonce = parts[REALM], parts[NONCE]
        return self.ask(ALLOCATE, udp)


one, two = Visitor(SECRET), Visitor(SECRET)
relays = []
for visitor in (one, two):
    kind, parts = visitor.allocate()
    if kind != ALLOCATE | DONE or RELAYED not in parts:
        wrong("it gives no relay for a right pass")
    relays.append(parts[RELAYED])
if Visitor("not " + SECRET).allocate()[0] != ALLOCATE | REFUSED:
    wrong("it does not refuse a wrong pass")
for visitor, other in ((one, relays[1]), (two, relays[0])):
    if visitor.ask(PERMIT, (PEER, other))[0] != PERMIT | DONE:
        wrong("it does not relay to itself")
# An address on the internet, Azure's own service for a machine's secrets, and this machine's
# local one.
for address in ("192.0.2.1", "169.254.169.254", "127.0.0.1"):
    kind, parts = one.ask(PERMIT, (PEER, crossed(address, 80)))
    if kind != PERMIT | REFUSED or parts.get(ERROR, b"")[2:4] != bytes([4, 3]):
        wrong("it does not refuse to relay to other addresses")
said = os.urandom(900)
one.say(SEND, (PEER, relays[1]), (CONTENT, said), signed=False)
kind, parts = two.hear()
if kind != DATA or parts.get(CONTENT) != said or parts.get(PEER) != relays[0]:
    wrong("it does not carry data between its relays")
with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as over_tcp:
    over_tcp.settimeout(1)
    if over_tcp.connect_ex(PLACE) == 0:
        wrong("it listens on TCP")
EOF
}

# Whether the coturn given can take the running one's place with the configuration on stdin. It
# is started twice for a few seconds on a spare port, which nobody can reach:
# - with its log on its output, where it must complain about no line. coturn only warns about
#   an option it does not know and runs without it, so a release that renamed `no-tcp` would
#   otherwise open TCP without a word.
# - as written, where it must do its work (turn_relays) and write nothing anywhere, since what
#   it writes names visitors' addresses.
# turn_accepts <turnserver> <spare port> [user to run it as]
turn_accepts() {
	local binary="$1" port="$2" user="${3:-}" as=() scratch version way tries answered complaints
	local wrong=""
	version="$("$binary" --version 2>/dev/null | head -n 1)" || true
	scratch="$(mktemp -d /tmp/hywt-turn-check.XXXXXX)" || return 1
	mkdir "$scratch/loud" "$scratch/written"
	sed -e "s/^listening-port=.*/listening-port=${port}/" > "$scratch/written.conf"
	sed -e 's/^log-file=.*/log-file=stdout/' -e '/^simple-log$/d' -e '/^no-stdout-log$/d' \
		"$scratch/written.conf" > "$scratch/loud.conf"
	grep -q -x 'log-file=stdout' "$scratch/loud.conf" || wrong="its configuration names no log"
	if [ -n "$user" ]; then
		chown -R "$user" "$scratch"
		as=(runuser -u "$user" --)
	fi
	for way in loud written; do
		[ -z "$wrong" ] || break
		(cd "$scratch/$way" && "${as[@]}" timeout "$([ "$way" = loud ] && echo 4 || echo 8)" \
			"$binary" -c "$scratch/$way.conf" --pidfile= > "$scratch/$way.said" 2>&1 || true) &
		answered=""
		for tries in $(seq 1 15); do
			sleep 0.2
			if turn_answers "$HYWT_PRIVATE_IP" "$port"; then answered=yes; break; fi
		done
		if [ -z "$answered" ]; then
			wrong="it does not answer with this configuration"
		elif [ "$way" = written ]; then
			wrong="$(turn_relays "$HYWT_PRIVATE_IP" "$port" "$scratch/written.conf" 2>&1 \
				| tail -n 1)"
		fi
		wait
		if [ "$way" = loud ]; then
			# Only an option's name is repeated: a line's value may be the secret.
			complaints="$(grep -E 'Bad configuration format|ERROR|[Dd]eprecated|DEPRECATED' \
				"$scratch/loud.said" | sed -e 's/^[^ ]* //' -e 's/=.*//' | sort -u || true)"
			[ -z "$complaints" ] || wrong="it says ${complaints//$'\n'/, }"
		# The folder it ran in and the ones coturn falls back to for a log of its own.
		elif [ -z "$wrong" ] && { [ -s "$scratch/written.said" ] || [ -n "$(find \
			"$scratch/written" /var/log /var/tmp /tmp -maxdepth 2 -type f \
			\( -path "$scratch/written/*" -o -name 'turn*' \) -newer "$scratch/loud.said" \
			2>/dev/null)" ]; }; then
			wrong="it writes a log"
		fi
	done
	rm -rf "$scratch"
	[ -z "$wrong" ] || { say "coturn ${version} cannot be used: ${wrong}"; return 1; }
}

# Waits for the running TURN server to answer.
turn_up() {
	local tries
	for tries in $(seq 1 10); do
		turn_answers "$HYWT_PRIVATE_IP" "$HYWT_TURN_PORT" && return 0
		sleep 1
	done
	return 1
}

# Removes builds of coturn: all but the one that runs, one waiting to, and the newest other.
turn_tidy() {
	local old kept="" named
	named=" $(readlink "$ROOT/coturn-current" || true) $(readlink "$ROOT/coturn-next" || true) "
	while read -r old; do
		case "$named" in *" $old "*) continue ;; esac
		[ -z "$kept" ] || rm -rf "$old"
		kept=yes
	done < <(ls -1dt "$ROOT"/coturn/*/ 2>/dev/null | sed 's:/$::')
}

# Finds coturn's newest release, and once it has been out for HYWT_COTURN_WAIT_DAYS nights,
# builds it, tries it, and leaves it as $ROOT/coturn-next. Nothing that runs is touched. Its
# checksum is taken when it is first seen and must still be the same when it is built: a
# release that is changed starts its wait again.
turn_find() {
	local running newest work seen="$STATE/coturn-seen"
	running="$(readlink "$ROOT/coturn-current")"
	running="${running##*/}"
	work="$(mktemp -d /var/tmp/hywt-coturn.XXXXXX)"
	trap "rm -rf '$work'" EXIT
	newest="$(turn_apart turn_newest "$work" nobody)" || fail "coturn's releases could not be read"
	if ! later "$newest" "${running%%-*}"; then
		rm -f "$seen" "$ROOT/coturn-next"
		return 0
	fi
	COTURN_VERSION="$newest"
	COTURN_SHA256="$(turn_apart turn_checksum "$work" nobody | tail -n 1)" \
		|| fail "coturn ${newest} could not be fetched"
	COTURN_HOME="$ROOT/coturn/${newest}-${COTURN_SHA256:0:12}"
	if [ "$(cat "$seen" 2>/dev/null || true)" != "$newest $COTURN_SHA256" ]; then
		say "$newest $COTURN_SHA256" > "$seen"
		rm -f "$ROOT/coturn-next"
	fi
	# Looks are a day apart, give or take minutes: half a day less tells the nights apart.
	if [ "$(($(date +%s) - $(stat -c %Y "$seen")))" \
		-lt "$((HYWT_COTURN_WAIT_DAYS * 86400 - 43200))" ]; then
		say "coturn ${newest} is out and waits ${HYWT_COTURN_WAIT_DAYS} nights"
		return 0
	fi
	[ "$(readlink "$ROOT/coturn-next" || true)" != "$COTURN_HOME" ] || return 0
	rm -f "$ROOT/coturn-next"
	[ "$(cat "$STATE/coturn-refused" 2>/dev/null || true)" != "$COTURN_HOME" ] \
		|| fail "coturn ${newest} did not run when it was switched to, and is not tried again"
	packages "${COTURN_BUILD_PACKAGES[@]}"
	turn_build "$COTURN_HOME" nobody
	turn_accepts "$COTURN_HOME/bin/turnserver" "$((HYWT_TURN_PORT + 1))" turnserver \
		< /etc/turnserver.conf || exit 1
	link "$COTURN_HOME" "$ROOT/coturn-next"
	say "coturn ${newest} is ready and waits for a moment with no room open"
}

# Restarts coturn as the release in $ROOT/coturn-next, and goes back to the one that ran when
# that one does not answer.
turn_switch() {
	local before next was is
	before="$(readlink "$ROOT/coturn-current")"
	next="$(readlink "$ROOT/coturn-next")"
	was="${before##*/}" is="${next##*/}"
	rm -f "$ROOT/coturn-next"
	link "$next" "$ROOT/coturn-current"
	if systemctl restart coturn.service && turn_up; then
		turn_tidy
		say "coturn ${is%%-*} runs in place of ${was%%-*}"
		return 0
	fi
	link "$before" "$ROOT/coturn-current"
	say "$next" > "$STATE/coturn-refused"
	# systemd gives up on a service that failed to start a few times in a row.
	systemctl reset-failed coturn.service || true
	systemctl restart coturn.service || true
	fail "coturn ${is%%-*} did not run, and ${was%%-*} was started again"
}

turn_server() {
	local secret="$ETC/turn.secret" changed="" rules=""
	local addition=/etc/systemd/system/coturn.service.d/hywt.conf
	turn_lock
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
Description=Hold each address to its allowance of relayed data
Before=coturn.service

[Service]
Type=oneshot
RemainAfterExit=yes
# What the room server shares with it: the seed, and the list hywt-spent writes.
Group=hywt
UMask=0027
RuntimeDirectory=hywt
RuntimeDirectoryMode=0750
RuntimeDirectoryPreserve=yes
ExecStart=/usr/local/sbin/hywt-turn-quota
ExecStop=-/usr/sbin/nft delete table inet hywt_turn

[Install]
WantedBy=multi-user.target
EOF
	# A new coturn or a new configuration is tried beside the running one before it replaces
	# it: one that fails stops the deployment here, with the TURN server as it was.
	[ "$(readlink "$ROOT/coturn-current" 2>/dev/null || true)" = "$COTURN_HOME" ] || changed=yes
	if [ -n "$changed" ] || ! turn_config | cmp -s - /etc/turnserver.conf; then
		turn_config | turn_accepts "$COTURN_HOME/bin/turnserver" "$((HYWT_TURN_PORT + 1))" \
			turnserver || fail "coturn ${COTURN_VERSION} does not take the TURN configuration"
	fi
	link "$COTURN_HOME" "$ROOT/coturn-current"
	install -d -m 0755 /etc/systemd/system/coturn.service.d
	turn_unit | write "$addition" 0644 root:root changed
	turn_config | write /etc/turnserver.conf 0640 root:turnserver changed
	systemctl unmask coturn.service >/dev/null 2>&1 || true
	systemctl daemon-reload
	systemctl enable hywt-turn-quota.service coturn.service >/dev/null 2>&1
	# Loading the rules again forgets what every address has spent, so only when they changed.
	# It restarts coturn too, which requires them.
	if [ -n "$rules" ] || { [ "$HYWT_RELAY_PERSON_MB" != 0 ] \
		&& ! nft list table inet hywt_turn >/dev/null 2>&1; }; then
		systemctl restart hywt-turn-quota.service
		TURN_RESTARTED=yes
	fi
	tell_spent
	if [ -n "$changed" ] || ! systemctl is-active --quiet coturn.service; then
		systemctl restart coturn.service || fail "the TURN server did not start"
		TURN_RESTARTED=yes
	fi
	turn_up || fail "the TURN server does not answer"
	turn_updates
	exec 9>&-
}

# Has the room server told who is past the allowance, when there is one.
tell_spent() {
	local changed="" tries
	spent_script | write /usr/local/sbin/hywt-spent 0755 root:root changed
	spent_unit | write /etc/systemd/system/hywt-spent.service 0644 root:root changed
	[ -z "$changed" ] || systemctl daemon-reload
	if [ "$HYWT_RELAY_PERSON_MB" = 0 ]; then
		systemctl disable --now hywt-spent.service >/dev/null 2>&1
		return 0
	fi
	systemctl enable --now hywt-spent.service >/dev/null 2>&1
	[ -z "$changed" ] || systemctl restart hywt-spent.service
	for tries in $(seq 1 10); do
		[ -z "$(find /run/hywt/spent -newermt '-30 seconds' 2>/dev/null)" ] || return 0
		sleep 1
	done
	fail "the room server is not told who has had their allowance"
}

# Has later releases of coturn install themselves, or stops that.
turn_updates() {
	local updates="" problem="$STATE/coturn-problem"
	# One that was ready was tried with the configuration from before: tonight's look tries it
	# again. So may one that did not run.
	rm -f "$ROOT/coturn-next" "$STATE/coturn-refused"
	TURN_PROBLEM="$(cat "$problem" 2>/dev/null || true)"
	rm -f "$problem"
	turn_update_script | write /usr/local/sbin/hywt-turn-update 0755 root:root
	turn_update_unit | write /etc/systemd/system/hywt-turn-update.service 0644 root:root updates
	turn_update_timer | write /etc/systemd/system/hywt-turn-update.timer 0644 root:root updates
	[ -z "$updates" ] || systemctl daemon-reload
	if [ "$HYWT_COTURN_UPDATES" = "yes" ]; then
		systemctl enable --now hywt-turn-update.timer >/dev/null 2>&1
		[ -z "$updates" ] || systemctl restart hywt-turn-update.timer
	else
		systemctl disable --now hywt-turn-update.timer >/dev/null 2>&1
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

# Keeps the key that posts feedback, when one was sent. The room server reads the file for each
# note, so a new key restarts nothing. Its first line is the app's id, which OpenSSL skips.
feedback_key() {
	local key="$ETC/feedback.key"
	[ -n "$HYWT_FEEDBACK_APP" ] && [ -n "$HYWT_FEEDBACK_KEY" ] || return 0
	case "$HYWT_FEEDBACK_APP" in
		*[!A-Za-z0-9.]*) say "Look at this: the feedback app's id is not one"; return 0 ;;
	esac
	if ! openssl pkey -noout 2>/dev/null <<< "$HYWT_FEEDBACK_KEY"; then
		say "Look at this: the feedback app's private key is not one"
		return 0
	fi
	printf '%s\n%s\n' "$HYWT_FEEDBACK_APP" "$HYWT_FEEDBACK_KEY" | tr -d '\r' \
		| write "$key" 0640 root:hywt
}

# Whether the room server has to restart for this release: something it was started with
# differs, or it does not run.
room_server_stale() {
	! unit | cmp -s - /etc/systemd/system/hywt.service \
		|| ! room_environment | cmp -s - "$ETC/env" \
		|| [ "$(readlink "$ROOT/current" 2>/dev/null)" != "$RELEASE" ] \
		|| [ "$(readlink "$ROOT/venv" 2>/dev/null)" != "$VENV" ] \
		|| ! systemctl is-active --quiet hywt.service
}

room_server() {
	local restart="" before
	before="$(readlink "$ROOT/current" 2>/dev/null || true)"
	if room_server_stale; then
		restart=yes
		# Asked right before the restart, and before anything of the running server is changed:
		# the same release sent again later finds it as stale as now.
		if [ "$HYWT_KEEP_ROOMS" = yes ] && ! quiet; then
			say "HYWT_BUSY tag=${HYWT_TAG} waits: the room server has to restart, and a room is open"
			exit 0
		fi
	fi
	unit | write /etc/systemd/system/hywt.service 0644 root:root
	room_environment | write "$ETC/env" 0644 root:root
	ln -sfn "$RELEASE" "$ROOT/current"
	ln -sfn "$VENV" "$ROOT/venv"
	systemctl daemon-reload
	systemctl enable hywt.service >/dev/null 2>&1
	if [ -n "$restart" ]; then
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
	turn_tidy
}

# Keeps the settings only Terraform knows when it sent them, and takes the kept ones when not.
settings() {
	local kept="$ETC/settings" name
	if [ -z "$HYWT_HOST" ]; then
		[ -f "$kept" ] || fail "this machine was never told its settings: run deploy.py once"
		# shellcheck source=/dev/null
		. "$kept"
	else
		install -d -m 0755 "$ETC"
		for name in "${KEPT_SETTINGS[@]}"; do
			printf '%s=%q\n' "$name" "${!name}"
		done | write "$kept" 0600 root:root
	fi
}

install_everything() {
	[ "$(id -u)" = "0" ] || fail "run as root"
	settings
	need HYWT_HOST; need HYWT_ORIGINS
	if [ -z "$HYWT_PRIVATE_IP" ]; then
		HYWT_PRIVATE_IP="$(ip -4 -o route get 1.1.1.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
	fi
	need HYWT_PRIVATE_IP
	TURN_RESTARTED=no TURN_PROBLEM="" ROOM_RESTARTED=no ROOMS_BEFORE=""
	packages caddy coturn nftables python3-venv curl
	machine_settings
	release
	turn_server
	feedback_key
	room_server
	proxy
	tidy
	# `server` is the release whose server runs: an earlier one, when this one's is the same.
	say "HYWT_OK tag=${HYWT_TAG} server=${RELEASE##*/} room_server_restarted=${ROOM_RESTARTED}" \
		"rooms_ended=${ROOMS_BEFORE:-0} turn_restarted=${TURN_RESTARTED} coturn=${COTURN_VERSION}"
	[ -z "$TURN_PROBLEM" ] || say "Look at this: coturn did not update itself: ${TURN_PROBLEM}"
	say "HYWT_HEALTH $(healthy)"
}

case "${1:-install}" in
	install) install_everything ;;
	turn-config) turn_config ;;
	caddy-config) caddy_config ;;
	quota-rules) quota_rules ;;
	spent-script) spent_script ;;
	spent-unit) spent_unit ;;
	unit) unit ;;
	turn-unit) turn_unit ;;
	turn-version) say "$COTURN_VERSION" ;;
	restart-rules) restart_rules ;;
	updates-script) updates_script ;;
	updates-unit) updates_unit ;;
	updates-timer) updates_timer ;;
	turn-update-script) turn_update_script ;;
	turn-update-unit) turn_update_unit ;;
	turn-update-timer) turn_update_timer ;;
	turn-newest)
		work="$(mktemp -d)"
		trap 'rm -rf "$work"' EXIT
		COTURN_VERSION="$(turn_apart turn_newest "$work")" \
			|| fail "coturn's releases could not be read"
		say "$COTURN_VERSION $(turn_apart turn_checksum "$work")"
		;;
	turn-check)
		[ -n "${2:-}" ] || fail "turn-check needs the turnserver to check"
		config="$(turn_config)" || { say "$config"; exit 1; }
		turn_accepts "$2" "$HYWT_TURN_PORT" <<< "$config" || fail "the TURN configuration is not taken"
		say "it takes the TURN configuration and does what the site needs"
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
