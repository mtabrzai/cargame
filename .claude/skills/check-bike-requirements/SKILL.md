---
name: check-bike-requirements
description: Re-verify the Bike Ride 3D game (mtabrzai/cargame) against requirements.md. Use after any change to the game, before pushing, or when asked if requirements are met.
---

# Check the bike game's requirements

`requirements.md` is the source of truth. Each row has an ID (G = game, H = holding the phone, S = phone and TV in sync, T = TV, sound and connection) and says how it is checked.

1. **Update requirements first.** If the owner asked for something new or changed their mind, edit `requirements.md` before the code. Write what the player experiences, in plain words, and keep existing IDs. Don't weaken a requirement to make a test pass; ask the owner.
2. **Give every new requirement a check.** Add a test whose name starts with its ID in `test/unit.js` (rules, tracks, tilt), `test/smoke.js` (phone-TV link, over a simulated bad Wi-Fi), `test/playtest.py` (what is on screen) or `test/device.js` (the real apps on Android). Mark it `person` only if it truly needs a real TV, phone or ears.
3. **Run `npm test`.** It fails if a requirement has no test, then checks rules, tilt and both servers. Needs Node 22+, and a JDK for the Fire TV server (a SKIP line means it was not tested).
4. **Run `npm run playtest`** and look at the pictures, using the playtest-bike-game skill.
5. **After pushing, read the "Try them on Android" jobs on GitHub.** They install the real apps on several Android versions. Their logs hold the pictures as `IMG name n base64` lines.
   When all pass, the tested apps wait as a draft on the Releases page. Publishing it is the owner's own button press.
6. **If `server.js` changed, change `MiniServer.java` the same way**, and the reverse. Game rules live only in `public/`.
7. **Report** as three short lists: failing (with ID), passing (count is enough), and needs a person. Never report a `person` item as passed unless someone tried it on real devices and said so.

When testing the link, test the ugly cases: Wi-Fi that vanishes without a goodbye, a phone that freezes, both apps restarted. A polite disconnect proves little.
