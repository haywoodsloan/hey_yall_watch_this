#!/usr/bin/env bash
# Builds the app with the Android SDK's own tools: no Gradle, and nothing is downloaded.
#
#   ANDROID_HOME=~/Android/Sdk tv/android/build.sh debug out/hywt-tv-debug.apk
#   ANDROID_HOME=~/Android/Sdk tv/android/build.sh release out/hywt-tv-unsigned.apk
#   ANDROID_HOME=~/Android/Sdk BUNDLETOOL=~/bundletool-all.jar \
#     tv/android/build.sh bundle out/hywt-tv-unsigned.aab
#
# A debug build is signed with a key made on the spot, can be inspected, and opens the page it is
# started with (README.md). A release build is left unsigned: README.md says how it is signed.
# A bundle is the release build in the form Google Play takes, also unsigned. It needs Google's
# bundletool, which is no part of the SDK.
set -euo pipefail

kind=${1:?debug, release, or bundle}
case $kind in debug | release | bundle) ;; *) echo "No such build: $kind" >&2; exit 2 ;; esac
[ "$kind" != bundle ] || : "${BUNDLETOOL:?the bundletool jar}"
mkdir -p "$(dirname "${2:?the file to make}")"
out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
cd "$(dirname "$0")"
newest() { printf '%s\n' "$@" | sort -V | tail -1; }
tools=${BUILD_TOOLS:-$(newest "${ANDROID_HOME:?the Android SDK}"/build-tools/*)}
android=${ANDROID_JAR:-$(newest "$ANDROID_HOME"/platforms/android-[0-9][0-9]/android.jar)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/gen" "$work/classes" "$work/dex"

# A bundle's resources and manifest are in another format than an app's.
case $kind in debug) mode=(--debug-mode) ;; bundle) mode=(--proto-format) ;; *) mode=() ;; esac
[ "$kind" = debug ] && dexed=debug || dexed=release
"$tools/aapt2" compile --dir res -o "$work/res.zip"
"$tools/aapt2" link -o "$work/app.apk" -I "$android" --manifest AndroidManifest.xml \
	--java "$work/gen" "${mode[@]}" "$work/res.zip"
find src "$work/gen" -name '*.java' > "$work/sources"
javac -encoding UTF-8 --release 11 -Xlint:all -Xlint:-options -Werror -classpath "$android" \
	-d "$work/classes" "@$work/sources"
find "$work/classes" -name '*.class' > "$work/compiled"
"$tools/d8" --min-api 26 --lib "$android" "--$dexed" --output "$work/dex" "@$work/compiled"
if [ "$kind" = bundle ]; then
	# The app's one module, laid out as bundletool wants it.
	mkdir "$work/base" "$work/base/manifest"
	unzip -q "$work/app.apk" -d "$work/base"
	mv "$work/base/AndroidManifest.xml" "$work/base/manifest/"
	mv "$work/dex" "$work/base/dex"
	(cd "$work/base" && zip -qXr "$work/base.zip" .)
	rm -f "$out"
	java -jar "$BUNDLETOOL" build-bundle --modules="$work/base.zip" --output="$out"
	echo "Built $out ($(stat -c %s "$out") bytes) with $(basename "$tools"), $(basename "$(dirname "$android")"), and bundletool $(java -jar "$BUNDLETOOL" version)"
	exit
fi
(cd "$work/dex" && zip -qX "$work/app.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/app.apk" "$work/aligned.apk"
if [ "$kind" = debug ]; then
	keytool -genkeypair -keystore "$work/key" -storepass testing -alias debug -keyalg RSA \
		-dname 'CN=Debug' -validity 365 2> /dev/null
	"$tools/apksigner" sign --ks "$work/key" --ks-pass pass:testing "$work/aligned.apk"
fi
mv "$work/aligned.apk" "$out"
echo "Built $out ($(stat -c %s "$out") bytes) with $(basename "$tools") and $(basename "$(dirname "$android")")"
