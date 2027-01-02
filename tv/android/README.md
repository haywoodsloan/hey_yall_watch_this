# The TV app

An app for sticks, boxes, and TVs that run Google TV or Android TV (Android 8 or newer). It
shows the live site in Android's own WebView and adds three things a page can't do on a TV:
ask the video chip what it plays, keep the screen on, and open Google Play on the WebView itself
when that needs an update. Everything a person sees is the site's
([On a TV](../../docs/features.md#on-a-tv)), so a deployment updates the app too. Only a change
in this folder needs a new app.

It only watches and listens. It asks for no permission but the network, and refuses the
microphone and the camera.

## Put it on a TV

The app isn't in an app store yet ([what a store needs](#in-an-app-store)). The signed app is
on the site, at `https://watchthis.mywire.org/tv.apk`.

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
| `MainActivity.java` | The WebView, the remote's Back, leaving the room with the app and coming back to it, opening a page again whose process died, and a screen for when the site can't be reached, the page keeps stopping, or the TV has no working WebView. |
| `Bridge.java` | What the page can call, as `HywtTV`: `plays`, `awake`, `updates`, and `update`. `web/js/tv.js` is the page's side. |
| `Store.java` | Google Play's page for the TV's WebView, the one thing the app opens outside itself. |
| `res/` | The name, the colors, and the launcher's icon and banner. |
| `build.sh` | The build. |

The WebView never leaves the site's own address, because the bridge is for the site alone. A
site on another address needs `SITE` changed (`MainActivity.java`), and the name of it in
`strings.xml`.

A TV whose WebView is missing, switched off, or too old for the page gets **Open Google Play**,
which shows Play's page for that WebView. It's there only where the TV has Google Play and
Google's own WebView: another maker's, such as a Fire TV's, comes with its system's updates, so
those TVs get the words alone. The page can't name what Play opens on.

## Build it

`build.sh` needs the Android SDK (build tools and one platform) and a JDK, and downloads
nothing:

```sh
ANDROID_HOME=~/Android/Sdk tv/android/build.sh debug out/hywt-tv-debug.apk
ANDROID_HOME=~/Android/Sdk tv/android/build.sh release out/hywt-tv-unsigned.apk
ANDROID_HOME=~/Android/Sdk BUNDLETOOL=~/bundletool-all.jar \
  tv/android/build.sh bundle out/hywt-tv-unsigned.aab
```

A bundle is the release build in the form Google Play takes. It needs Google's
[bundletool](https://github.com/google/bundletool/releases), which isn't part of the SDK.

GitHub builds all three on each change here, and tries the debug one, and the app a store
would make from the bundle, on an emulated TV
([tests](../../docs/testing.md#the-tv-app-teststv)). A debug build also opens another page, and
can start as on a TV with no working WebView:

```sh
adb reverse tcp:8080 tcp:8080
adb shell am start -n hywt.tv/.MainActivity --es address "http://localhost:8080/?tv"
adb shell am start -n hywt.tv/.MainActivity --ez no_webview true
```

## Release it

Android installs an update only if it's signed with the same key as the app it replaces. The key
isn't in this repository, and never may be.

1. Raise `versionCode` and `versionName` in `AndroidManifest.xml`, and push to a branch.
2. Once the **TV app** run has passed, take its release build and its bundle:
   `hywt-tv-unsigned.apk` and `hywt-tv-unsigned.aab` in the run's files, or the same bytes as
   text in the log of its **Build** step.
3. Sign the app: `apksigner sign --ks <the key> --out web/tv.apk hywt-tv-unsigned.apk`
4. Put both figures below in place. The unit tests (`tv-app.test.mjs`) check them, so the
   app on the site is always the one this folder builds.
5. Sign the bundle, for the stores:
   `jarsigner -keystore <the key> -sigalg SHA256withRSA -digestalg SHA-256 hywt-tv-unsigned.aab <the key's name>`

## In an app store

A store never takes a `versionCode` twice, so each release goes to the site and the stores
together.

- **Google Play** takes the signed bundle. Its listing needs the TV banner, at least one
  picture of the app on a TV, and Android TV switched on under the app's form factors. Have
  Play sign the app with the same key as the app on the site ("use your own key" when the app
  is created), or a TV can't update one with the other.
- **Amazon's Appstore** takes `web/tv.apk` as it is, for Fire TVs that run Fire OS. The ones
  that run Vega need another kind of app.

What Google checks in a TV app, and where the app answers it:

| Google asks | Here |
| --- | --- |
| Every control works with the remote's arrows, OK, and Back, and Back leads out. | [On a TV](../../docs/features.md#on-a-tv) |
| The screen stays on only while video plays. | `wake` in `web/js/ui/tv-view.js` |
| No sound once the app is left. | `onStop` in `MainActivity.java` |
| Nothing opens a browser. | `shouldOverrideUrlLoading`, and `Store.java` names Google Play alone |
| A launcher banner with the app's name, 320 by 180. | `res/drawable-nodpi/banner.png` |
| Text and controls stay off the screen's outer 5%. | `.tv` in `web/css/app.css` |

| | |
| --- | --- |
| Version | `1.3` |
| SHA-256 of `web/tv.apk` | `10ef0d8822150739a4c1fa398192b222c844bea9e7def9fdeb54dcfa98db49b6` |
| SHA-256 of what it was built from | `8dc50e88526d8de3413bf9dcc29855c70e3557f346f209f6d981d2221ee14850` |
