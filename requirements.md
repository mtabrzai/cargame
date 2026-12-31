# Bike Ride 3D: requirements

Every requirement has an ID. "Checked by" says how it is re-verified:
**unit** = `test/unit.js`, **link** = `test/smoke.js`, **play** = `test/playtest.py` (real TV page + real phone page),
**device** = `test/device.js` (both real apps on a virtual Android device, run by GitHub on every push),
**person** = needs a human with a real TV and phone. `test/coverage.js` fails if an ID has no matching test.

## The game

| ID | Requirement | Checked by |
|---|---|---|
| G1 | It is a **bike** game in real 3D, seen from behind the bike | play, device |
| G2 | Four tracks to choose from: Mountain Road, Neon City, Desert Canyon, Tropical Coast | unit, play |
| G3 | Lots of curves: at least 15 bends on every track | unit |
| G4 | Bends push the bike outwards, so the player has to steer through them | unit |
| G5 | Each track has its own obstacles, still and moving (rocks, goats, camels, giant crabs, traffic...) | unit |
| G6 | Helpful items: coins, boost pads, jump ramps, shields, coin magnets | unit |
| G7 | Every track can be finished without crashing, and never blocks all lanes at once | unit |
| G8 | A finish line, with time, coins, crashes and 1 to 3 stars | unit, play |
| G9 | A crash costs time, then the bike gets back up with a short safe period | unit |
| G10 | The bike speeds up by itself; the only pedal is the brake | unit, play |
| G11 | Best time and stars are remembered on the TV | play |

## Holding the phone

People hold the phone sideways and **upright, like watching a movie**, with both hands, and look at the TV.

| ID | Requirement | Checked by |
|---|---|---|
| H1 | Turning the phone left steers left, turning it right steers right | unit, play |
| H2 | Works upright, leaned back, or nearly flat, and either way round (charging port left or right) | unit |
| H3 | Turning your body or leaning the phone forward/back does not steer | unit |
| H4 | A shaky hand does not wobble the bike | unit |
| H5 | A quick turn is felt within 0.1 second | unit |
| H6 | "Straight" is set to how the player holds the phone at GO, and can be reset with one button | unit, play |
| H7 | A comfortable wrist turn (30 degrees) gives full steering | unit |
| H8 | Brake works with either thumb, is big enough to hit without looking, and sits in from the edge so gripping does not press it | play |
| H9 | The phone vibrates for crashes, coins, jumps and the start, and never goes to sleep mid-ride | device, person |
| H10 | Feels natural for a whole ride: no arm strain, no fighting the bike | person |

## Phone and TV in sync

Pairing should feel like it isn't there: open both apps and ride. On the screen, the bike should feel attached to your hands.

| ID | Requirement | Checked by |
|---|---|---|
| S1 | The phone finds the TV by itself. No address to type, and it does not matter which app is opened first | link, device |
| S2 | The 4-letter code is entered once per phone. After that the phone connects by itself, even if both apps were closed or the TV got a new address | link, play, device |
| S3 | The bike on screen starts to lean within 0.15 s of the hand turning, and is most of the way there within 0.3 s | unit, play |
| S4 | After a Wi-Fi hiccup the bike follows where the phone is now, not where it was | link |
| S5 | If the phone's signal vanishes without warning, the ride pauses within 1.5 s instead of riding on alone | link, play |
| S6 | When the signal is back, the phone reconnects within 2 s and the ride carries on after a 3-2-1, without touching anything | link, play |
| S7 | Phone and TV always show the same thing: menu, ride, paused or result | play, device |
| S8 | One phone steers at a time. Another phone can take over with one tap | play |
| S9 | A phone that has gone dead never slows down the TV or another phone | link |
| S10 | The phone and TV say so when the Wi-Fi is weak | play |
| S11 | A button pressed while the phone is reconnecting still counts | link |
| S12 | The real apps pair, steer the right way round and reconnect on a real Android system | device |
| S13 | A phone or TV that is put away does not stay on or keep searching: the phone may sleep 3 minutes after the last touch, the TV after 10 | link, device |

## TV, sound and connection

| ID | Requirement | Checked by |
|---|---|---|
| T1 | Upcoming bends are announced on screen and by roadside arrow boards | play |
| T2 | Engine, wind, skid, coin, crash, boost, countdown and finish sounds, plus music for each track; can be muted from the phone | play |
| T3 | Phone pairs with the TV over Wi-Fi using the 4-letter code; a wrong code gives a clear message | link, play |
| T4 | If the phone app is closed or left mid-ride the game pauses, and can be resumed from the phone or the TV remote | link, play |
| T5 | Playable with the Fire TV remote alone | play |
| T6 | Works without internet: nothing is loaded from outside | link |
| T7 | The Node server and the server inside the Fire TV app behave the same | link |
| T8 | Smooth on a real Fire TV Stick (picture detail drops automatically if needed); a TV that is too old says so instead of staying black | device, person |
| T9 | Sound is clear and well balanced on real TV speakers | person |
