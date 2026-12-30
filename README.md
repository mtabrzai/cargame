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

GitHub builds both apps on every push: open the latest [Actions run](https://github.com/mtabrzai/cargame/actions/workflows/build-apks.yml)
and download `bike-ride-apks`. Install **both** (an old remote does not work with the new game):

```bash
adb install bike-ride-tv.apk   # Fire TV
adb install br-remote.apk      # phone
```

If Android refuses to update an older version, uninstall it first (each build is signed with a new test key).

## Play

1. Put the TV and phone on the same Wi-Fi and open **Bike Ride** on the TV. It shows a 4-letter code.
2. Open **BR Remote**, tap **FIND TV**, **CONNECT**, and enter the code.
3. Choose a track and press **START**. Hold the phone comfortably: however you hold it at GO counts as straight.

No phone at hand? The Fire TV remote works too: left/right steers, down brakes, OK pauses.

## Try it on a computer

Needs Node.js 18 or newer, nothing to install.

```bash
node server.js     # TV page: http://localhost:8080/   phone page: http://<computer-ip>:8080/remote
```

Phone browsers only allow tilt on secure (https) pages, so in a plain browser you get left/right buttons instead.
Use the BR Remote app for tilt.

## Checks

```bash
npm test           # requirements list, rules, tracks, tilt, phone-TV link (Node 22+; a JDK also tests the Fire TV server)
npm run playtest   # plays the game with a simulated phone and saves pictures (Python + Playwright)
```

[requirements.md](requirements.md) lists every requirement and how it is checked.

## Layout

```
public/tilt.js      phone position -> steering
public/tracks.js    the four tracks and what is on them
public/sim.js       riding physics and rules
public/scene.js     3D world, bike, camera, effects (three.js, bundled)
public/audio.js     engine, effects and music, all generated
public/game.js      TV page        public/remote.js   phone page
server.js           passes messages between TV and phone (MiniServer.java does the same inside the TV app)
.claude/skills/     how to re-check requirements and playtest
```
