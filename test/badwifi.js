'use strict';
// Behaves like Wi-Fi between phone and TV, for the tests: everything the phone sends goes through here.
//   delay, jitter  extra milliseconds each way
//   hiccup         true: everything waits; false: it all arrives at once
//   drop           true: signal gone. Nothing passes and NOBODY IS TOLD, like walking out of range. New connections hang.
//                  false: signal back for new connections; the old ones stay dead
//   cut            true: connections close properly
const net = require('net');

function badWifi(listen, target) {
  let cfg = { delay: 0, jitter: 0, drop: false, hiccup: false };
  const links = new Set();
  const server = net.createServer({ allowHalfOpen: true }, (a) => {
    a.setNoDelay(true); a.on('error', () => {});
    const link = { ends: [a], dead: cfg.drop, held: [] };
    links.add(link);
    if (link.dead) { a.pause(); return; }
    const b = net.connect(target, '127.0.0.1'); b.setNoDelay(true); link.ends.push(b);
    b.on('error', () => { if (!link.dead) a.destroy(); });
    for (const [from, to] of [[a, b], [b, a]]) {
      let at = 0;
      const pass = (d) => { if (!link.dead && !to.destroyed) to.write(d); };
      from.on('data', (d) => {
        if (link.dead) return;
        if (cfg.hiccup) { link.held.push(() => pass(d)); return; }
        const now = Date.now(); at = Math.max(at, now + cfg.delay + Math.random() * cfg.jitter);
        if (at <= now) pass(d); else setTimeout(pass, at - now, d);
      });
      const after = (f) => { const go = () => { if (link.dead) return; if (cfg.hiccup || link.held.length) link.held.push(f); else setTimeout(f, Math.max(0, at - Date.now()) + 1); }; go(); };
      from.on('end', () => after(() => to.end()));             // goodbye never overtakes what was said before
      from.on('close', () => after(() => { to.destroy(); links.delete(link); }));
    }
  });
  return {
    ready: new Promise((r) => server.listen(listen, '127.0.0.1', r)),
    set(change) {
      if (change.drop) for (const l of links) l.dead = true;
      if (change.cut) for (const l of links) l.ends.forEach((e) => e.destroy());
      cfg = { ...cfg, ...change, cut: false };
      if (change.hiccup === false) for (const l of links) l.held.splice(0).forEach((f) => f());
    },
    close() { server.close(); for (const l of links) l.ends.forEach((e) => e.destroy()); },
  };
}
module.exports = badWifi;

// From another program: node test/badwifi.js <listen> <target>, then one JSON line per change
if (require.main === module) {
  const w = badWifi(+process.argv[2], +process.argv[3]);
  w.ready.then(() => console.log('ready'));
  require('readline').createInterface({ input: process.stdin }).on('line', (l) => { w.set(JSON.parse(l)); console.log('ok'); }).on('close', () => process.exit(0));
}
