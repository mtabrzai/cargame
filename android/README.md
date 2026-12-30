# Building the two APKs (Fire TV + phone)

The game is web-based, and the APKs are self-contained apps around it (same
connection model as your other projects: **the Fire TV hosts the game, the phone
connects directly to the TV over Wi-Fi — no laptop/server machine needed**). One
Gradle project builds **both** via product flavors:

| Flavor | applicationId | App name | What it does |
|---|---|---|---|
| `tv` | `com.bikeride.tv` | Bike Ride | Runs the game server **in-process** (`MiniServer.java`: HTTP + WebSocket, passes messages between TV and phone like `server.js`), serves the bundled web app from `assets/web/`, loads `http://127.0.0.1:8080/` in a WebView, and answers UDP discovery probes on port 8772 |
| `remote` | `com.bikeride.remote` | BR Remote | **FIND TV** button broadcasts a UDP discovery probe (`BIKERIDE_DISCOVER 1`) and lists TVs found on the Wi-Fi (or enter the TV's `IP:8080` manually), then loads `http://<tv-ip>:8080/remote` in a WebView |

Pairing: the TV lobby shows a 4-letter **room code** (with a **NEW CODE** button);
the phone remote page asks for that code and then streams input to the TV.

Phone controls: hold the phone sideways and upright and turn it like a handlebar. The app reads the
direction of gravity and passes it to the page with `window.__brGravity(x, y, z, displayRotation)`
(browsers block tilt on plain-HTTP pages); `public/tilt.js` turns it into steering. The bike speeds up by
itself and **BRAKE** is under both thumbs. The app keeps the screen on and stays in landscape.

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
the server runs inside the app. D-pad arrows steer as a fallback; MENU / the ⚙
button reopens the CONNECT screen (retries the server if it failed to start).

**Phone:** `adb install br-remote.apk`, open **BR Remote** on the same Wi-Fi, tap
**FIND TV** (or type the TV's `IP:8080`), **CONNECT**, enter the 4-letter room code
from the TV, then **START**. Hold the phone upright in landscape and turn it to
steer; press BRAKE to slow down.

## Requirements at runtime

- TV and phone on the same Wi-Fi (LAN only, by design — the room code is the only
  pairing secret). Cleartext HTTP is allowed in the manifest for this.
- `minSdk 24` covers Fire TV Stick (Fire OS 6+, incl. 6.7.1.1) and virtually all
  phones.
