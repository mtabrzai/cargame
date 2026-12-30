"""Plays the real game: opens the TV page and the phone page in two browsers, tilts the phone, looks at the result.

  pip install playwright && playwright install chromium
  python3 test/playtest.py [screenshot-folder]

Test names start with the requirement they prove (requirements.md)."""
import math, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'test', 'shots')
BASE = 'http://127.0.0.1:8125'
fails = []


def check(name, ok, info=''):
    print(('PASS' if ok else 'FAIL') + ': ' + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def until(page, js, ms=20000):
    try:
        page.wait_for_function(js, timeout=ms)
        return True
    except Exception:
        return False


def main():
    os.makedirs(SHOTS, exist_ok=True)
    srv = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env={**os.environ, 'PORT': '8125', 'HOST': '127.0.0.1'}, stdout=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/healthz'); break
            except Exception:
                time.sleep(0.1)
        with sync_playwright() as p:
            b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'])
            errors = []
            tv = b.new_context(viewport={'width': 960, 'height': 540}).new_page()
            ph = b.new_context(viewport={'width': 800, 'height': 360}, has_touch=True, is_mobile=True).new_page()
            for pg in (tv, ph):
                pg.on('pageerror', lambda e: errors.append(str(e)))
            shot = lambda pg, n: pg.screenshot(path=os.path.join(SHOTS, n + '.png'))
            tv.goto(BASE + '/?fixed')
            check('G1 the 3D world loads', until(tv, 'window.__br && __br.track && __br.code', 60000))
            code = tv.evaluate('__br.code'); time.sleep(1); shot(tv, 'tv-menu')

            ph.goto(BASE + '/remote'); shot(ph, 'phone-connect')
            ph.fill('#code-input', 'ZZZZ' if code != 'ZZZZ' else 'YYYY'); ph.tap('#join-btn')
            check('T3 wrong code is explained on the phone', until(ph, "/not found/i.test(document.getElementById('conn-error').textContent)", 4000))
            ph.fill('#code-input', code); ph.tap('#join-btn')
            check('T3 phone joins with the TV code', until(ph, "!document.getElementById('menu-screen').hidden", 5000))

            # the phone in the player's hands: sent the way the Android app sends it, 40 times a second
            ph.evaluate("""() => { window.turn = 0; setInterval(() => { const a = turn * Math.PI / 180;
                __brGravity(9.81 * Math.cos(a) * 0.97, 9.81 * Math.sin(a), 9.81 * Math.cos(a) * 0.24, 90); }, 25); }""")
            turn = lambda d: ph.evaluate(f'window.turn = {d}')

            names = []
            for i, t in enumerate(['mountain', 'neon', 'desert', 'coast']):
                ph.tap(f'#tracks .card[data-i="{i}"]')
                ok = until(tv, f"__br.track.id === '{t}' && document.querySelector('#cards .on.{t}')", 30000)
                names.append(ok)
            shot(ph, 'phone-tracks')
            check('G2 all four tracks can be chosen from the phone', all(names))
            ph.tap('#tracks .card[data-i="2"]'); until(tv, "__br.track.id === 'desert'", 30000)

            turn(5)  # a slightly crooked natural hold
            ph.tap('#start-btn')
            check('G10 ride starts from the phone and speeds up by itself', until(tv, "__br.ride && __br.ride.status === 'ride' && __br.ride.v > 15", 60000))
            time.sleep(0.6); check('H6 the natural hold counts as straight', abs(tv.evaluate('__br.ride.steer')) < 0.05, tv.evaluate('__br.ride.steer'))
            tv.evaluate('__br.ride.items.forEach(i => { i.gone = true; })')
            res = {}
            for side, d in (('left', -25), ('right', 25)):
                turn(5 + d); time.sleep(0.5); res[side] = tv.evaluate('[__br.ride.steer, __br.ride.vl]')
                if side == 'right':
                    shot(tv, 'tv-steer-right'); shot(ph, 'phone-ride')
                turn(5); time.sleep(0.5)
            check('H1 phone turned left steers left, right steers right', res['left'][0] < -0.4 and res['right'][0] > 0.4, str(res))
            v0 = tv.evaluate('__br.ride.v')
            for n in (0, 1):
                ph.evaluate(f"document.querySelectorAll('[data-brake]')[{n}].dispatchEvent(new PointerEvent('pointerdown', {{bubbles: true, pointerId: 1}}))")
                until(tv, '__br.ride.brake', 3000); time.sleep(1); v1 = tv.evaluate('__br.ride.v')
                ph.evaluate(f"document.querySelectorAll('[data-brake]')[{n}].dispatchEvent(new PointerEvent('pointerup', {{bubbles: true, pointerId: 1}}))")
                check(f'G10 {"left" if n == 0 else "right"} brake slows the bike', v1 < v0 - 5, f'{v0 * 3.6:.0f} to {v1 * 3.6:.0f} km/h')
                until(tv, f'!__br.ride.brake && __br.ride.v > {v1 + 6}', 15000); v0 = tv.evaluate('__br.ride.v')
            box = ph.evaluate("[...document.querySelectorAll('[data-brake]')].map(e => { const r = e.getBoundingClientRect(); return [r.left, innerWidth - r.right, r.width, r.height]; })")
            check('H8 brakes are thumb-sized, one per hand, in from the edge', box[0][0] >= 20 and box[1][1] >= 20 and all(q[2] >= 150 and q[3] >= 150 for q in box), str([[round(v) for v in q] for q in box]))
            check('T2 sound and music are playing', tv.evaluate("__br.sound.ready && __br.sound.song === 'desert' && __br.sound.step > 0"))
            tv.evaluate("(() => { const r = __br.ride, T = __br.track; for (let s = r.s + 60; s < T.L; s += 5) if (Math.abs(T.curv(s)) > 0.01) { r.s = s - 45; break; } })()")
            check('T1 the next bend is announced', until(tv, "document.getElementById('bend').classList.contains('on')", 5000)); shot(tv, 'tv-bend')

            ph.tap('#pause-btn'); check('T2 sound can be muted from the phone', until(ph, "!document.getElementById('pause-panel').hidden", 4000)); shot(ph, 'phone-paused')
            ph.tap('#pause-mute'); check('T2 mute reaches the TV', until(tv, '__br.sound.muted', 3000)); ph.tap('#pause-mute')
            ph.tap('#resume-btn'); until(tv, "__br.mode === 'ride'", 4000); time.sleep(2.5)
            ph.goto('about:blank'); check('T4 losing the phone pauses the ride', until(tv, "__br.mode === 'paused' && /disconnected/.test(document.getElementById('pausetext').textContent)", 5000)); shot(tv, 'tv-phone-lost')
            ph.goto(f'{BASE}/remote?room={code}'); check('T4 reopening the phone page carries on', until(ph, "!document.getElementById('pause-panel').hidden && !document.getElementById('ride-screen').hidden", 6000))
            ph.tap('#resume-btn'); until(tv, "__br.mode === 'ride'", 4000)

            tv.evaluate("(() => { const r = __br.ride; r.items.forEach(i => { i.gone = true; }); r.s = __br.track.L - 60; r.d = 0; r.coins = 90; })()")
            check('G8 finish line shows time, coins, crashes and stars', until(tv, "__br.mode === 'result' && document.querySelectorAll('#rows tr').length === 4 && document.querySelector('#stars i.on')", 40000)); time.sleep(1.5); shot(tv, 'tv-result'); shot(ph, 'phone-result')
            check('G11 best time and stars are saved', tv.evaluate("+localStorage.getItem('best3d.desert') > 0 && +localStorage.getItem('stars3d.desert') > 0"))

            # Fire TV remote only
            tv.keyboard.press('ArrowRight'); until(tv, "__br.mode === 'lobby'", 3000); tv.keyboard.press('Enter')
            until(tv, "__br.ride && __br.ride.status === 'ride' && __br.ride.v > 10", 60000); ph.goto('about:blank'); time.sleep(1)
            if tv.evaluate("__br.mode") == 'paused':
                tv.keyboard.press('Enter'); time.sleep(2.5)
            tv.keyboard.down('ArrowRight'); time.sleep(0.8); st = tv.evaluate('__br.ride.steer'); tv.keyboard.up('ArrowRight')
            check('T5 the TV remote alone can start, steer and go back', st > 0.4 and tv.evaluate('__brBack()') and tv.evaluate('__br.mode') == 'paused', round(st, 2))

            for t in ['mountain', 'neon', 'desert', 'coast']:   # pictures of every track for a person (or Claude) to look at
                tv.goto(f'{BASE}/?track={t}&bot&fixed&auto'); until(tv, "window.__br && __br.ride && __br.track.id", 60000)
                for n, f in enumerate([0.12, 0.45, 0.8]):
                    tv.evaluate(f"(() => {{ const r = __br.ride; while (r.s < __br.track.L * {f}) {{ BRSim.autopilot(r); r.step(1 / 60); }} r.events.length = 0; }})()"); time.sleep(1.2); shot(tv, f'track-{t}-{n + 1}')
                calls = tv.evaluate('__br.stage.renderer.info.render'); check(f'G1 {t} is light enough for a TV stick', calls['calls'] < 160 and calls['triangles'] < 200000, f"{calls['calls']} draws, {calls['triangles']} triangles")
            check('G1 no errors on either screen', not errors, '; '.join(sorted(set(errors)))[:300])
            b.close()
    finally:
        srv.kill()
    print(f'\n{len(fails)} FAILED' if fails else '\nALL PLAY CHECKS PASSED', '- pictures in', os.path.abspath(SHOTS))
    sys.exit(1 if fails else 0)


main()
