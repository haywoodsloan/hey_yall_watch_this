#!/usr/bin/env bash
# Builds the app with the Android SDK's own tools: no Gradle, and nothing is downloaded.
#
#   ANDROID_HOME=~/Android/Sdk tv/android/build.sh debug out/hywt-tv-debug.apk
#   ANDROID_HOME=~/Android/Sdk tv/android/build.sh release out/hywt-tv-unsigned.apk
#
# A debug build is signed with a key made on the spot, can be inspected, and opens the page it is
# started with (README.md). A release build is left unsigned: README.md says how it is signed.
set -euo pipefail

kind=${1:?debug or release}
mkdir -p "$(dirname "${2:?the file to make}")"
out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
cd "$(dirname "$0")"
newest() { printf '%s\n' "$@" | sort -V | tail -1; }
tools=${BUILD_TOOLS:-$(newest "${ANDROID_HOME:?the Android SDK}"/build-tools/*)}
android=${ANDROID_JAR:-$(newest "$ANDROID_HOME"/platforms/android-[0-9][0-9]/android.jar)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/gen" "$work/classes" "$work/dex"

[ "$kind" = debug ] && mode=(--debug-mode) || mode=()
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -o "$work/app.apk" -I "$android" --manifest AndroidManifest.xml \
	--java "$work/gen" "${mode[@]}" "$work/res.zip"
find src "$work/gen" -name '*.java' > "$work/sources"
javac -encoding UTF-8 --release 11 -Xlint:all -Xlint:-options -Werror -classpath "$android" \
	-d "$work/classes" "@$work/sources"
find "$work/classes" -name '*.class' > "$work/compiled"
"$tools/d8" --min-api 26 --lib "$android" "--$kind" --output "$work/dex" "@$work/compiled"
(cd "$work/dex" && zip -qX "$work/app.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/app.apk" "$work/aligned.apk"
if [ "$kind" = debug ]; then
	keytool -genkeypair -keystore "$work/key" -storepass testing -alias debug -keyalg RSA \
		-dname 'CN=Debug' -validity 365 2> /dev/null
	"$tools/apksigner" sign --ks "$work/key" --ks-pass pass:testing "$work/aligned.apk"
fi
mv "$work/aligned.apk" "$out"
echo "Built $out ($(stat -c %s "$out") bytes) with $(basename "$tools") and $(basename "$(dirname "$android")")"
