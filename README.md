# Bike Ride 3D

A 3D bike game for the TV, steered by turning your phone like a handlebar.

- **Fire TV (Bike Ride app):** shows the game, seen from behind the bike.
- **Phone (BR Remote app):** the handlebar. Hold it sideways and upright, like watching a movie. Turn it left or right to steer. Press BRAKE with either thumb. The bike speeds up by itself.

## Tracks

| Track | Level | What to expect |
|---|---|---|
| Mountain Road | Hard | Tight curves, rocks, logs, rolling boulders, goats, jeeps |
| Neon City | Medium | Night traffic, road barriers, cones, drones |
| Desert Canyon | Easy | Fast sweeping bends, tumbleweeds, camels, sand |
| Tropical Coast | Medium | Sea bridges, giant crabs, beach balls, tuk-tuks |

Collect coins, hit boost pads and ramps, and pick up shields and coin magnets. You earn one star for finishing,
one for beating the star time and one for collecting 60% of the coins.

## Install

You need both apps:

| Install on | App |
|---|---|
| Android phone | **[br-remote.apk](https://github.com/mtabrzai/cargame/releases/latest/download/br-remote.apk)** |
| Fire TV | **[bike-ride-tv.apk](https://github.com/mtabrzai/cargame/releases/latest/download/bike-ride-tv.apk)** |

On the phone, tap the link and allow your browser to install it. The [Releases page](https://github.com/mtabrzai/cargame/releases)
explains the Fire TV step by step. With a computer, `adb install <file>` works for both.

Uninstall an older version first: each build is signed with a new test key. The files in `apk/` are still the old 2D game.

**Publishing a new version:** raise `versionCode` and `versionName` in `android/app/build.gradle` and push. GitHub builds both
apps and tries them on five virtual devices. If everything passes, exactly those files wait in a draft on the Releases page that
only the owner can see. Choose Edit, then **Publish release**.

## Play

1. Put the TV and phone on the same Wi-Fi. Open **Bike Ride** on the TV and **BR Remote** on the phone, in any order.
2. The phone finds the TV by itself. The first time only, enter the 4-letter code from the TV.
3. Turn the phone: the little handlebar in the TV menu turns with it. Choose a track and press **START**.
   However you hold the phone at GO counts as straight.

From then on, opening both apps is enough.

- **Wi-Fi drops out?** The ride pauses and carries on by itself when the phone is back.
- **Another player?** Open BR Remote on a second phone. One phone steers at a time, the other can take over with one tap.
- **Forget all phones:** press ▲ on the TV remote in the menu for a new code.
- **No phone at hand?** The Fire TV remote works too: left/right steers, down brakes, OK pauses.
- **Phone cannot find the TV?** Some guest networks keep devices apart. Use the normal home Wi-Fi, or type the address shown in the TV menu.

## Try it on a computer

Needs Node.js 18 or newer, nothing to install.

```bash
node server.js     # TV page: http://localhost:8080/   phone page: http://<computer-ip>:8080/remote
```

The BR Remote app finds a computer running the game just like it finds a TV. Phone browsers only allow tilt on
secure (https) pages, so in a plain browser you get left/right buttons instead.

## Checks

```bash
npm test             # requirements list, rules, tracks, tilt, and the phone-TV link over a simulated bad Wi-Fi (Node 22+, JDK)
npm run playtest     # plays the game with a simulated phone and saves pictures (Python + Playwright)
node test/device.js  # both real apps on an Android device or emulator (GitHub runs this on every push)
```

[requirements.md](requirements.md) lists every requirement and how it is checked.

## Layout

```
public/tilt.js      phone position -> steering
public/tracks.js    the four tracks and what is on them
public/sim.js       riding physics and rules
public/scene.js     3D world, bike, camera, effects (three.js, bundled)
public/audio.js     engine, effects and music, all generated
public/link.js      phone-TV connection: finding the way back, who steers, is the phone still there
public/game.js      TV page        public/remote.js   phone page
server.js           passes messages between TV and phone (MiniServer.java does the same inside the TV app)
.claude/skills/     how to re-check requirements and playtest
```
