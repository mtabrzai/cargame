"""Plays the real game: opens the TV page and the phone page in two browsers, tilts the phone, looks at the result.
Everything the phone sends goes through a simulated Wi-Fi (test/badwifi.js) that can be weak or disappear.

  pip install playwright && playwright install chromium
  python3 test/playtest.py [screenshot-folder]

Test names start with the requirement they prove (requirements.md)."""
import json, os, statistics, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'test', 'shots')
BASE, WIFI = 'http://127.0.0.1:8125', 'http://127.0.0.1:8126'
fails = []


def check(name, ok, info=''):
    print(('PASS' if ok else 'FAIL') + ': ' + name + (f'  ({info})' if info != '' else ''), flush=True)
    if not ok:
        fails.append(name)


def until(page, js, ms=20000):
    """Seconds until something is true on the page, or None."""
    t = time.time()
    while (time.time() - t) * 1000 < ms:
        try:
            if page.evaluate(js):
                return time.time() - t
        except Exception:
            pass
        time.sleep(0.02)
    return None


def main():
    os.makedirs(SHOTS, exist_ok=True)
    srv = subprocess.Popen(['node', 'server.js'], cwd=ROOT, env={**os.environ, 'PORT': '8125', 'HOST': '127.0.0.1'}, stdout=subprocess.DEVNULL)
    net = subprocess.Popen(['node', 'test/badwifi.js', '8126', '8125'], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def wifi(**change):
        net.stdin.write(json.dumps(change) + '\n'); net.stdin.flush(); net.stdout.readline()

    try:
        net.stdout.readline()
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + '/healthz'); break
            except Exception:
                time.sleep(0.1)
        with sync_playwright() as p:
            b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'])
            errors = []

            def new_page(size, phone=False):
                c = b.new_context(viewport=size, **({'has_touch': True, 'is_mobile': True} if phone else {}))
                pg = c.new_page(); pg.on('pageerror', lambda e: errors.append(str(e))); return pg
            shot = lambda pg, n: pg.screenshot(path=os.path.join(SHOTS, n + '.png'))
            PHONE = {'width': 760, 'height': 340}
            tv, ph = new_page({'width': 960, 'height': 540}), new_page(PHONE, True)

            # ---- pairing
            tv.goto(BASE + '/?fixed')
            check('G1 the 3D world loads', until(tv, '!!(window.__br && __br.track && __br.code)', 60000) is not None)
            code = tv.evaluate('__br.code'); time.sleep(1); shot(tv, 'tv-menu')
            ph.goto(WIFI + '/remote'); until(ph, "!document.getElementById('code-screen').hidden", 5000)

            def enter(pg, text):
                for c in text:
                    pg.tap(f'#pad [data-c="{c}"]')
            enter(ph, 'ZZZZ' if code != 'ZZZZ' else 'YYYY')
            check('T3 a wrong code is explained on the phone', until(ph, "/did not match/.test(document.getElementById('code-error').textContent)", 5000) is not None); shot(ph, 'phone-wrong-code')
            enter(ph, code)
            check('T3 the phone joins with the code from the TV', until(ph, "!document.getElementById('menu-screen').hidden", 5000) is not None)

            # the phone in the player's hands: sent the way the Android app sends it, 100 times a second
            HANDS = """() => { window.turn = window.turn || 0; setInterval(() => { const a = turn * Math.PI / 180;
                __brGravity(9.81 * Math.cos(a) * 0.97, 9.81 * Math.sin(a), 9.81 * Math.cos(a) * 0.24, 90, performance.now()); }, 10); }"""
            ph.evaluate(HANDS)
            turn = lambda d, pg=ph: pg.evaluate(f'window.turn = {d}')
            turn(20); time.sleep(0.6); angle = tv.evaluate("document.getElementById('bar3').style.transform"); shot(tv, 'tv-menu-phone'); turn(0)
            check('S7 the handlebar in the TV menu moves with the phone', 'rotate(1' in angle or 'rotate(2' in angle, angle)

            names = []
            for i, t in enumerate(['mountain', 'neon', 'desert', 'coast']):
                ph.tap(f'#tracks .card[data-i="{i}"]')
                names.append(until(tv, f"__br.track.id === '{t}' && !!document.querySelector('#cards .on.{t}')", 30000) is not None and until(ph, f"!!document.querySelector('#tracks .on.{t}')", 2000) is not None)
            shot(ph, 'phone-tracks')
            check('G2 all four tracks can be chosen from the phone', all(names))
            ph.tap('#tracks .card[data-i="2"]'); until(tv, "__br.track.id === 'desert'", 30000)

            # ---- riding
            turn(5)  # a slightly crooked natural hold
            ph.tap('#start-btn')
            check('G10 ride starts from the phone and speeds up by itself', until(tv, "!!__br.ride && __br.ride.status === 'ride' && __br.ride.v > 15", 60000) is not None)
            time.sleep(0.6); check('H6 the natural hold counts as straight', abs(tv.evaluate('__br.ride.steer')) < 0.05, tv.evaluate('__br.ride.steer'))
            tv.evaluate('__br.ride.items.forEach(i => { i.gone = true; })')
            res = {}
            for side, d in (('left', -25), ('right', 25)):
                turn(5 + d); time.sleep(0.5); res[side] = tv.evaluate('[+__br.ride.steer.toFixed(2), +__br.ride.lean.toFixed(2)]')
                if side == 'right':
                    shot(tv, 'tv-steer-right'); shot(ph, 'phone-ride')
                turn(5); time.sleep(0.5)
            check('H1 phone turned left steers and leans left, right goes right', res['left'][0] < -0.4 and res['left'][1] < -0.2 and res['right'][0] > 0.4 and res['right'][1] > 0.2, str(res))

            # how long from the hand to the TV: both pages share this computer's clock. Small picture, because a computer
            # without a graphics chip draws the big one at 13 pictures a second, and that would be all we measure
            tv.set_viewport_size({'width': 320, 'height': 180}); time.sleep(0.5)
            tv.evaluate("""() => { window.got = []; const r = __br.ride; let s = r.steer; Object.defineProperty(r, 'steer', { get() { return s; }, set(v) { if (Math.abs(v) > 0.2 && Math.abs(s) <= 0.2) got.push(Date.now()); s = v; } }); }""")
            delays = []
            for _ in range(8):
                n = tv.evaluate('got.length'); t0 = ph.evaluate('(() => { window.turn = 27; return Date.now(); })()'); time.sleep(0.35)
                g = tv.evaluate('got'); delays.append(g[n] - t0 if len(g) > n else 999); turn(5); time.sleep(0.35); tv.evaluate('__br.ride.d = 0')
            check('S3 a turn of the phone is on the TV in a blink', statistics.median(delays) < 60, f'usually {statistics.median(delays):.0f} ms, at most {max(delays)} ms')

            tv.set_viewport_size({'width': 960, 'height': 540}); time.sleep(0.5)
            v0 = tv.evaluate('__br.ride.v')
            for n in (0, 1):
                press = lambda kind: ph.evaluate(f"document.querySelectorAll('[data-brake]')[{n}].dispatchEvent(new PointerEvent('{kind}', {{bubbles: true, pointerId: 1}}))")
                press('pointerdown'); until(tv, '__br.ride.brake', 3000); time.sleep(1); v1 = tv.evaluate('__br.ride.v'); press('pointerup')
                check(f'G10 {"left" if n == 0 else "right"} brake slows the bike', v1 < v0 - 5, f'{v0 * 3.6:.0f} to {v1 * 3.6:.0f} km/h')
                until(tv, f'!__br.ride.brake && __br.ride.v > {v1 + 6}', 15000); v0 = tv.evaluate('__br.ride.v')
            box = ph.evaluate("[...document.querySelectorAll('[data-brake]')].map(e => { const r = e.getBoundingClientRect(); return [r.left, innerWidth - r.right, r.width, r.height]; })")
            check('H8 brakes are thumb-sized, one per hand, in from the edge', box[0][0] >= 20 and box[1][1] >= 20 and all(q[2] >= 150 and q[3] >= 150 for q in box), str([[round(v) for v in q] for q in box]))
            check('T2 sound and music are playing', tv.evaluate("__br.sound.ready && __br.sound.song === 'desert' && __br.sound.step > 0"))
            tv.evaluate("(() => { const r = __br.ride, T = __br.track; for (let s = 300; s < T.L; s += 5) if (Math.abs(T.curv(s)) > 0.01) { r.s = s - 45; break; } })()")
            check('T1 the next bend is announced', until(tv, "document.getElementById('bend').classList.contains('on')", 5000) is not None); shot(tv, 'tv-bend')
            back_to = 'window.__stay = setInterval(() => { if (__br.ride && __br.ride.s > 900) { __br.ride.s = 300; __br.ride.d = 0; } }, 200)'   # keep this ride going
            tv.evaluate(back_to)

            # ---- pause and resume, both screens together
            def both(state, ms=3000):
                a = until(tv, f"__br.mode === '{state}'", ms); c = until(ph, f"!!__brRemote.state && __brRemote.state.st === '{state}'", ms); return None if a is None or c is None else a + c
            ph.tap('#pause-btn'); t = both('paused'); check('S7 PAUSE on the phone pauses both', t is not None and t < 0.6, f'{t:.2f} s' if t else 'never'); shot(ph, 'phone-paused')
            ph.tap('#pause-mute'); check('T2 mute on the phone reaches the TV', until(tv, '__br.sound.muted', 3000) is not None); ph.tap('#pause-mute')
            ph.tap('#resume-btn'); t = both('ride'); check('S7 RESUME carries on on both', t is not None and t < 0.6, f'{t:.2f} s' if t else 'never'); time.sleep(2.2)
            tv.keyboard.press('Enter'); t = both('paused'); check('S7 pausing with the TV remote shows on the phone', t is not None and t < 0.6, f'{t:.2f} s' if t else 'never')
            ph.tap('#resume-btn'); both('ride'); time.sleep(2.2)

            # ---- the phone loses Wi-Fi in the middle of a ride, without warning
            def lose_wifi():   # seconds until the ride paused, by the TV's own clock (asking a busy TV takes time too)
                t0 = time.time(); wifi(drop=True)
                return tv.evaluate('__br.pausedAt') / 1000 - t0 if until(tv, "__br.mode === 'paused'", 9000) is not None else None
            t = lose_wifi(); check('S5 Wi-Fi gone without warning: the TV pauses', t is not None and t < 1.5, f'{t:.2f} s' if t else 'never')
            check('S5 the phone says it is reconnecting', until(ph, "!document.getElementById('cover').hidden && /Reconnecting/.test(document.getElementById('cover-title').textContent)", 4000) is not None); time.sleep(1)
            shot(tv, 'tv-waiting-for-phone'); shot(ph, 'phone-reconnecting'); pos = tv.evaluate('__br.ride.s'); time.sleep(1.5)
            check('S5 the bike waits', tv.evaluate('__br.ride.s') == pos and tv.evaluate('__br.pausedBy') == 'link')
            wifi(drop=False); t = until(tv, "__br.mode === 'ride'", 6000)
            check('S6 Wi-Fi back: carries on by itself', t is not None and t < 2, f'{t:.2f} s' if t else 'never')
            check('S6 after a 3-2-1, with working steering', tv.evaluate('__br.resuming') and until(tv, f'!__br.resuming && __br.ride.s > {pos} + 3', 6000) is not None)
            turn(30); check('S6 steering works again', until(tv, '__br.ride.steer > 0.4', 1500) is not None); turn(5)
            time.sleep(1); wifi(cut=True); time.sleep(1.5); check('S6 a brief disconnect is not even noticed', tv.evaluate('__br.mode') == 'ride' and ph.evaluate("document.getElementById('cover').hidden"))

            # ---- a TV that is slow, or freezes for a moment
            tv.set_viewport_size({'width': 320, 'height': 180})
            tv.evaluate("() => { const s = __br.stage, f = s.render.bind(s); window.__slow = 0; s.render = (...a) => { f(...a); const e = performance.now() + window.__slow; while (performance.now() < e); }; }")
            blamed = 0
            for ms in (900, 1300, 2000, 2800, 1100, 1600):
                tv.evaluate(f'window.__slow = {ms}'); time.sleep(0.1); tv.evaluate('window.__slow = 0'); time.sleep(1); blamed += tv.evaluate('__br.mode') != 'ride'
            check('S5 a TV that freezes for a moment does not blame the phone', blamed == 0, f'{blamed} of 6 freezes, 0.9 to 2.8 s long')
            tv.evaluate('window.__slow = 300'); time.sleep(2); t = lose_wifi()
            check('S5 a very slow TV (3 pictures a second) still notices a lost phone in time', t is not None and t < 1.7, f'{t:.2f} s' if t else 'never')
            wifi(drop=False); check('S6 and carries on', until(tv, "__br.mode === 'ride' && !__br.resuming", 9000) is not None); tv.evaluate('window.__slow = 0'); tv.set_viewport_size({'width': 960, 'height': 540}); time.sleep(0.5)

            wifi(delay=100, jitter=60); check('S10 weak Wi-Fi is shown on the phone and the TV', until(ph, "/Weak Wi-Fi/.test(document.getElementById('ride-msg').textContent)", 9000) is not None and until(tv, "document.getElementById('weak').classList.contains('on')", 4000) is not None); shot(tv, 'tv-weak-wifi')
            wifi(delay=0, jitter=0)

            # ---- a second phone
            p2 = new_page(PHONE, True); p2.goto(f'{WIFI}/remote?room={code}'); p2.evaluate(HANDS)
            check('S8 a second phone sees that someone else is steering', until(p2, "!document.getElementById('other-panel').hidden", 6000) is not None); shot(p2, 'phone-second')
            turn(0, p2); p2.evaluate('window.turn = -30'); time.sleep(0.5); check('S8 and cannot disturb the ride', abs(tv.evaluate('__br.ride.steer')) < 0.1, tv.evaluate('__br.ride.steer'))
            p2.tap('#take-btn'); check('S8 it takes over with one tap', until(tv, '__br.ride.steer < -0.4', 3000) is not None and until(ph, "!document.getElementById('other-panel').hidden", 2000) is not None)
            ph.tap('#take-btn'); until(tv, '__br.ride.steer > -0.1', 3000); p2.context.close(); time.sleep(0.3)
            check('S8 the other phone leaving changes nothing', tv.evaluate('__br.mode') == 'ride')

            # ---- the phone app is left, closed, opened again
            ph.goto('about:blank'); check('T4 closing the phone page pauses the ride', until(tv, "__br.mode === 'paused'", 5000) is not None); time.sleep(0.3)
            ph.goto(WIFI + '/remote'); t = until(ph, "!!window.__brRemote && __brRemote.link.state === 'on' && !!__brRemote.state", 8000)
            check('S2 opened again: connected without entering the code', t is not None and t < 3, f'{t:.2f} s' if t else 'never')
            ph.evaluate(HANDS)
            if until(ph, "!document.getElementById('pause-panel').hidden", 1500) is not None:
                ph.tap('#resume-btn')
            check('T4 and the ride goes on', until(tv, "__br.mode === 'ride' && !__br.resuming", 6000) is not None)

            tv.evaluate("(() => { clearInterval(window.__stay); const r = __br.ride; r.items.forEach(i => { i.gone = true; }); r.s = __br.track.L - 60; r.d = 0; r.coins = 90; })()")
            check('G8 finish line shows time, coins, crashes and stars', until(tv, "__br.mode === 'result' && document.querySelectorAll('#rows tr').length === 4 && !!document.querySelector('#stars i.on')", 40000) is not None); time.sleep(1.5); shot(tv, 'tv-result'); shot(ph, 'phone-result')
            check('S7 the result is on the phone too', ph.evaluate("!document.getElementById('result-line').hidden && document.getElementById('start-btn').textContent === 'RIDE AGAIN'"))
            check('G11 best time and stars are saved', tv.evaluate("+localStorage.getItem('best3d.desert') > 0 && +localStorage.getItem('stars3d.desert') > 0"))

            # ---- TV app closed and opened again: same code, phone comes back by itself
            tv.reload(); until(tv, '!!(window.__br && __br.track && __br.code)', 60000)
            check('S2 TV opened again: same code, the phone is back by itself', tv.evaluate('__br.code') == code and until(ph, "__brRemote.link.state === 'on' && !document.getElementById('menu-screen').hidden", 5000) is not None)

            # ---- Fire TV remote only
            ph.context.close(); until(tv, '__br.cockpit.phones.length === 0', 9000)
            tv.keyboard.press('ArrowRight'); time.sleep(0.2); tv.keyboard.press('Enter')
            until(tv, "!!__br.ride && __br.ride.status === 'ride' && __br.ride.v > 10", 60000)
            tv.keyboard.down('ArrowRight'); time.sleep(0.8); st = tv.evaluate('__br.ride.steer'); tv.keyboard.up('ArrowRight'); time.sleep(2)
            check('T5 the TV remote alone can start, steer, ride on and go back', st > 0.4 and tv.evaluate('__br.mode') == 'ride' and tv.evaluate('__brBack()') and tv.evaluate('__br.mode') == 'paused', round(st, 2))

            for t in ['mountain', 'neon', 'desert', 'coast']:   # pictures of every track for a person (or Claude) to look at
                tv.goto(f'{BASE}/?track={t}&bot&fixed&auto'); until(tv, '!!(window.__br && __br.ride && __br.track.id)', 60000)
                for n, f in enumerate([0.12, 0.45, 0.8]):
                    tv.evaluate(f"(() => {{ const r = __br.ride; while (r.s < __br.track.L * {f}) {{ BRSim.autopilot(r); r.step(1 / 60); }} r.events.length = 0; }})()"); time.sleep(1.2); shot(tv, f'track-{t}-{n + 1}')
                calls = tv.evaluate('__br.stage.renderer.info.render'); check(f'G1 {t} is light enough for a TV stick', calls['calls'] < 160 and calls['triangles'] < 200000, f"{calls['calls']} draws, {calls['triangles']} triangles")
            check('G1 no errors on either screen', not errors, '; '.join(sorted(set(errors)))[:300])
            b.close()
    finally:
        srv.kill(); net.kill()
    print(f'\n{len(fails)} FAILED: ' + ' | '.join(fails) if fails else '\nALL PLAY CHECKS PASSED', '- pictures in', os.path.abspath(SHOTS))
    sys.exit(1 if fails else 0)


main()
