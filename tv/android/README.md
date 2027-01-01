# The TV app

An app for sticks, boxes, and TVs that run Google TV or Android TV (Android 8 or newer). It
shows the live site in Android's own WebView and adds the two things a page can't do on a TV:
ask the video chip what it plays, and keep the screen on. Everything a person sees is the site's
([On a TV](../../docs/features.md#on-a-tv)), so a deployment updates the app too. Only a change
in this folder needs a new app.

It only watches and listens. It asks for no permission but the network, and refuses the
microphone and the camera.

## Put it on a TV

The app isn't in an app store. The signed app is on the site, at
`https://watchthis.mywire.org/tv.apk`.

1. On the TV, install **Downloader by AFTVnews** (free) from the Play Store.
2. Open it, type `watchthis.mywire.org/tv.apk`, and select **Go**.
3. Android asks to let Downloader install apps. Select **Settings**, switch Downloader on, go
   back, and select **Install**.

From a computer with [adb](https://developer.android.com/tools/adb), after switching on the
TV's developer options and network debugging:

```sh
adb connect <the TV's address>
adb install -r tv.apk
```

Installing a newer one over it keeps its settings. Older Fire TV sticks run Android and take the
same app, untested. The newer ones that run Vega don't.

The app isn't registered with Google. During 2027,
[Android will ask for that](https://developer.android.com/blog/posts/android-developer-verification-2027)
before it installs an app from outside a store in the usual way. A free
[limited distribution account](https://developer.android.com/developer-verification/guides/limited-distribution)
covers 50 devices. `adb` keeps working without one.

## How it works

| File | Role |
| --- | --- |
| `MainActivity.java` | The WebView, the remote's Back, leaving the room with the app and coming back to it, and a screen for when the site can't be reached. |
| `Bridge.java` | What the page can call, as `HywtTV`: `plays` and `awake`. `web/js/tv.js` is the page's side. |
| `res/` | The name, the colors, and the launcher's icon and banner. |
| `build.sh` | The build. |

The WebView never leaves the site's own address, because the bridge is for the site alone. A
site on another address needs `SITE` changed (`MainActivity.java`), and the name of it in
`strings.xml`.

## Build it

`build.sh` needs the Android SDK (build tools and one platform) and a JDK, and downloads
nothing:

```sh
ANDROID_HOME=~/Android/Sdk tv/android/build.sh debug out/hywt-tv-debug.apk
ANDROID_HOME=~/Android/Sdk tv/android/build.sh release out/hywt-tv-unsigned.apk
```

GitHub builds both on each change here and tries the debug one on an emulated TV
([tests](../../docs/testing.md#the-tv-app-teststv)). A debug build also opens another page:

```sh
adb reverse tcp:8080 tcp:8080
adb shell am start -n hywt.tv/.MainActivity --es address "http://localhost:8080/?tv"
```

## Release it

Android installs an update only if it's signed with the same key as the app it replaces. The key
isn't in this repository, and never may be.

1. Raise `versionCode` and `versionName` in `AndroidManifest.xml`, and push to a branch.
2. Once the **TV app** run has passed, take its release build: `hywt-tv-unsigned.apk` in the
   run's files, or the same bytes as text in the log of its **Build** step.
3. Sign it: `apksigner sign --ks <the key> --out web/tv.apk hywt-tv-unsigned.apk`
4. Put both figures below in place. The unit tests (`tv-app.test.mjs`) check them, so the
   app on the site is always the one this folder builds.

| | |
| --- | --- |
| Version | `1.0` |
| SHA-256 of `web/tv.apk` | `6947c25abf339717b721ed66c4dd7f57e63649c927f1e90abdff5cd6ae375bde` |
| SHA-256 of what it was built from | `bf67c8ee2102b12726483d62c29558efcf32d97e183c536f99abf9e6937562cf` |
