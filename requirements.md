# Bike Ride — Requirements

A two-app bike game: the game screen runs on a **Fire TV**, the controller runs on a
**mobile phone**, and both connect to each other **over Wi-Fi**.

## Functional requirements

### FR-1 — Fire TV game screen (App 1)
- FR-1.1 The game is displayed fullscreen on the Fire TV (canvas, overscan-safe letterbox).
- FR-1.2 A top-down **bike** rides up a vertically scrolling 4-lane road; the road,
  lane dashes and roadside scroll with speed.
- FR-1.3 The bike moves **left and right** across the road following the phone's tilt;
  it leans into the steering direction.
- FR-1.4 **Cars (and occasional trucks) spawn in lanes and drive toward the bike**;
  hitting one costs a life (brief invincibility + blink afterwards).
- FR-1.5 **Coins** spawn on the road; collecting one adds +25 points.
- FR-1.6 Speed is controlled from the phone: hold **GAS** to accelerate, **BRAKE** to
  de-accelerate, release both for cruise. Speed also ramps gently with distance.
- FR-1.7 **3 lives**; score = distance + coin points; best score is remembered; game over
  after 3 crashes, restartable from the phone.
- FR-1.8 Difficulty **levels** (every 1500 px of distance, max 5): traffic spawns faster.
- FR-1.9 The TV lobby shows a **4-letter room code** (with a NEW CODE button); countdown
  and game-over screens; crash particles, screen shake, popup text.
- FR-1.10 The Fire TV remote D-pad works as a fallback (arrow keys steer, Space starts).

### FR-2 — Mobile remote (App 2)
- FR-2.1 The phone app connects to the Fire TV game **over Wi-Fi** by entering the
  4-letter room code shown on the TV (FIND TV button auto-discovers the TV on the LAN).
- FR-2.2 **Tilt to steer:** hold the phone horizontally, tilt left/right to move the bike
  left/right; hold it straight to go straight. The tilt signal is low-pass filtered with
  a deadzone (both natively in the APK and in the web page), so hand shake does not move
  the bike.
- FR-2.3 **GAS / BRAKE buttons** (hold) accelerate / de-accelerate; cruise when neither
  is held. Small ◀ ▶ buttons nudge the bike as a non-tilt fallback.
- FR-2.4 **START / RESTART** button on the phone.
- FR-2.5 Live status on the phone: room code, score, lives, speed %, game state, and a
  steering indicator showing the bike's position.
- FR-2.6 Haptic (vibration) feedback on crash / coin / game over.

### FR-3 — Connectivity / platform
- FR-3.1 Both apps connect through the game server on the same Wi-Fi (WebSocket). The
  Fire TV APK runs the server **in-process**, so no laptop is needed; a standalone
  `node server.js` also works and the same web pages run against it.
- FR-3.2 Each app is deliverable as a **web page** (browser / PWA) **and as an installable
  APK** (Android TV wrapper for the Fire TV, Android wrapper for the phone).

## Non-functional requirements

- NFR-1 Zero-dependency server (Node.js >= 18, no `npm install` needed).
- NFR-2 Game simulation runs server-side at 60 fps; clients only render / send input.
- NFR-3 Display scales to any TV resolution and is overscan-safe.
- NFR-4 LAN-only by default; the room code is the only pairing secret; cleartext HTTP
  is confined to the local network.
- NFR-5 `npm test` runs an end-to-end smoke test (server + fake display + fake remote
  over real WebSockets) covering pairing, steering, speed, traffic, crash/lives,
  game over and restart.
