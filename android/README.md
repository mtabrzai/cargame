# Building the two APKs (Fire TV + phone)

The game is web-based, and the APKs are self-contained apps around it (same
connection model as your other projects: **the Fire TV hosts the game, the phone
connects directly to the TV over Wi-Fi — no laptop/server machine needed**). One
Gradle project builds **both** via product flavors:

| Flavor | applicationId | App name | What it does |
|---|---|---|---|
| `tv` | `com.bikeride.tv` | Bike Ride | Runs the game server **in-process** (`MiniServer.java`: HTTP + WebSocket, passes messages between TV and phone like `server.js`), serves the bundled web app from `assets/web/`, loads `http://127.0.0.1:8080/` in a WebView, and answers UDP discovery probes on port 8772 |
| `remote` | `com.bikeride.remote` | BR Remote | Finds the TV by itself (`Discovery.java`): the TV used last time, then a UDP question to everyone on the Wi-Fi (`BIKERIDE_DISCOVER 1`), then knocking on every address of the home network. Then loads `http://<tv-ip>:8080/remote` in a WebView |

Pairing: the TV menu shows a 4-letter code. The phone asks for it once and remembers it; the TV keeps the same code
until someone presses ▲ in its menu.

The apps do what a web page cannot:

- **Tilt:** browsers block it on plain-HTTP pages. The app reads the direction of gravity 100 times a second and passes it
  on with `window.__brGravity(x, y, z, displayRotation, milliseconds)`; `public/tilt.js` turns it into steering.
- **A quick Wi-Fi link:** both apps hold a low-latency Wi-Fi lock while on screen, the TV also a multicast lock (without it
  Android drops the phone's question). The phone app stays on Wi-Fi even if mobile data looks better.
- **Memory, vibration, staying awake:** see `Bridge` in `MainActivity.kt` for everything the page may ask of the app.

## Build (any machine with JDK 17 + Android SDK; Android Studio optional)

```bash
cd android
# with a Gradle 8.x distribution and ANDROID_HOME set:
gradle :app:assembleTvRelease :app:assembleRemoteRelease
# the web app from ../public is copied into the tv flavor's assets automatically
```

Or in Android Studio: **File → Open** → `android/`, then Build → APK, tick
`tvRelease` + `remoteRelease`. Sign with your keystore (or `zipalign` +
`apksigner` the unsigned outputs).

## Install & play

**Fire TV:** enable *Settings → My Fire TV → Developer options → ADB debugging*
and *Apps from Unknown Sources*, then `adb install bike-ride-tv.apk` (or sideload
via file manager). The app appears on the Fire TV home screen (leanback banner),
landscape, fullscreen, and **immediately shows the game lobby with a room code** —
the server runs inside the app. D-pad arrows steer as a fallback.

**Phone:** `adb install br-remote.apk` and open **BR Remote** on the same Wi-Fi. It finds the TV by itself; enter the
4-letter code the first time, then press **START**. Hold the phone upright in landscape and turn it to steer; press
BRAKE to slow down.

## Requirements at runtime

- TV and phone on the same Wi-Fi (LAN only, by design — the room code is the only
  pairing secret). Cleartext HTTP is allowed in the manifest for this.
- `minSdk 24` covers Fire TV Stick (Fire OS 6+, incl. 6.7.1.1) and virtually all
  phones. The TV's **Amazon WebView** (Appstore) must be from late 2018 or newer; the game says so if it is not.
