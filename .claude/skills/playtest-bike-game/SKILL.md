---
name: playtest-bike-game
description: Playtest the Bike Ride 3D game (mtabrzai/cargame) for looks, feel and phone comfort. Use when changing tracks, steering, visuals, sound or phone screens.
---

# Playtest the bike game

Passing tests is not enough: look at the game the way a player would.

## Look
Run `python3 test/playtest.py <folder>`, then open the pictures of every track, the menu, the result and all phone screens. Check:
- The road ahead is readable at a glance: you can see the next bend and which lane is open.
- Obstacles stand out from the road on every track, especially Neon City at night.
- Nothing floats, pokes through the road, or flickers. No giant flakes or sparks close to the camera.
- TV text is readable from a sofa and stays away from the screen edges.

## The person holding the phone
They hold it sideways and upright, like watching a movie, both hands on the ends, eyes on the TV.
- Anything needed while riding must work without looking at the phone: only tilt and the two brake pads.
- Never steer from deviceorientation beta/gamma directly. Those angles jump when the phone is upright. Use the gravity direction through `public/tilt.js`.
- Full steering must stay within a comfortable wrist turn (about 30 degrees), and a resting hand must not steer.
- Gripping the ends must not press a button. The Back gesture must pause, not quit.

## Fair and fun
- A crash should feel like the player's mistake: obstacles visible for at least 2 seconds, one lane always open.
- If a track or physics number changed, compare the rider's time in `test/unit.js` with `parS`. The star time should be about 12-15% slower than the robot rider.

## Ask the owner to try on real devices
Give a short list: steering feel over a whole ride, vibration, sound balance on the TV, smoothness on the Fire TV Stick. Adjust `CFG` in `public/tilt.js` (`full` lower = more sensitive, `deadzone` higher = calmer) or `P` in `public/sim.js` from what they say.
