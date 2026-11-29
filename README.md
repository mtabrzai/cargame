# Bike Ride

A two-app **bike game**: the game screen runs on a **Fire TV**, the controller runs
on a **mobile phone**, and both connect to each other **over Wi-Fi**.

- **App 1 — Fire TV (`tv` flavor APK, or the web display):** a top-down endless
  rider. A bike rides up a scrolling 4-lane road. Dodge the cars, grab the coins.
  3 lives, score = distance + coins, best score remembered. The TV lobby shows a
  4-letter **room code**.
- **App 2 — phone (`remote` flavor APK, or the web remote at `/remote`):** hold the
  phone **horizontally** and **tilt left/right to steer** (hold it straight to go
  straight — the tilt is smoothed with a low-pass filter + deadzone, so normal hand
  shake does not move the bike). **GAS / BRAKE buttons** (hold) accelerate and
  de-accelerate, plus a **START/RESTART** button and live score/lives/speed HUD.

## Run it (web flow, no build needed)

Requires Node.js >= 18. No `npm install` — the server is zero-dependency.

```bash
node server.js          # or: npm start
```

Then on the same Wi-Fi:

- **Fire TV / TV browser:** open `http://<this-machine-ip>:8080/` — the game + room code.
- **Phone:** open `http://<this-machine-ip>:8080/remote` — enter the 4-letter code, START.

Or run the test suite:

```bash
npm test                # starts the server, plays a full round over WebSocket, asserts everything
```

## APK files (prebuilt, committed on the branch)

Signed debug-key APKs are committed under [`apk/`](apk) on the delivery branch:

- [`apk/bike-ride-tv.apk`](https://raw.githubusercontent.com/mtabrzai/cargame/vibe/bikegame-ba42df/apk/bike-ride-tv.apk) — Fire TV app
- [`apk/br-remote.apk`](https://raw.githubusercontent.com/mtabrzai/cargame/vibe/bikegame-ba42df/apk/br-remote.apk) — phone remote app

The repo is private, so open those links while logged in to GitHub (or use the
web UI: branch → `apk/` → file → Download), or grab the `bike-ride-apks` artifact
from the latest [Actions run](https://github.com/mtabrzai/cargame/actions/workflows/build-apks.yml)
(the `.github/workflows/build-apks.yml` workflow rebuilds both APKs on every push/PR).
Install with `adb install apk/bike-ride-tv.apk` (Fire TV) and `adb install apk/br-remote.apk`
(phone). Note: these are signed with a CI debug key — if you previously installed a
build signed with a different key, uninstall it first.

## Android apps (Fire TV + phone)

See [`android/README.md`](android/README.md). One Gradle project builds **both** APKs:

| Flavor | applicationId | App | Purpose |
|---|---|---|---|
| `tv` | `com.bikeride.tv` | **Bike Ride** | Self-contained Fire TV app: runs the game server in-process (`MiniServer.java`, a port of `server.js`), serves the bundled web game, shows the room code |
| `remote` | `com.bikeride.remote` | **BR Remote** | Phone app: FIND TV over UDP (or enter `IP:8080`), loads the TV's `/remote` page; native accelerometer tilt is injected into the page (works where `deviceorientation` is blocked on plain HTTP) |

Build with `gradle :app:assembleTvRelease :app:assembleRemoteRelease` (JDK 17 +
Android SDK) or in Android Studio, then `adb install` the APKs.

## How it works

```
phone (BR Remote APK / browser /remote)          Fire TV (Bike Ride APK / browser /)
        |  WebSocket {t:hello,i,v,a}                      |  WebSocket {t:welcome,s,e}
        +------------------> game server <---------------+
                         (60 fps simulation,
                          4-letter rooms)
```

- The simulation is **server-authoritative** (60 ticks/s): clients only render state
  and stream input (`i` = steering 0..1, `v` = throttle 0..1, `a` = start/restart).
- Messages out: `s` (state: bike, speed, traffic, coins, score, lives), `e` (events:
  `start`, `crash`, `coin`, `level`, `over`).
- Pairing is a 4-letter room code shown on the TV. LAN-only by design.

## Layout

```
server.js            zero-dependency Node server: static files + WebSocket + 60 fps bike sim
lib/wsmini.js        minimal RFC 6455 WebSocket server implementation
public/index.html    Fire TV display page (canvas game)
public/game.js      TV renderer (road, bike, cars, coins, HUD, lobby, effects)
public/remote.html   phone remote page
public/remote.js     phone controller (smoothed tilt, gas/brake, start, HUD)
test/smoke.js        end-to-end smoke test over real WebSockets
android/             Gradle project building both APKs (tv + remote flavors)
```
