'use strict';

// Lets the phone app find the game on the Wi-Fi: answers "BIKERIDE_DISCOVER 1" sent to UDP port 8772.
// Same as in MiniServer.java. The room code is never part of the answer.

const dgram = require('dgram');
const os = require('os');

const UDP_PORT = 8772;
const REQUEST = 'BIKERIDE_DISCOVER 1';
const REPLY = 'BIKERIDE 1 ';

// Best guess for the home network: wired or Wi-Fi first, never virtual or phone-to-phone links
function lanIPv4() {
  let best = null;
  let bestScore = -1;
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    if (/^(p2p|tun|tap|ppp|docker|br-|veth|virbr|rmnet|dummy|utun|awdl|llw|vmnet|zt|tailscale)/i.test(name)) continue;
    for (const i of list || []) {
      if (i.family !== 'IPv4' || i.internal || i.address.startsWith('169.254.')) continue;
      const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address);
      const score = (home ? 2 : 0) + (/^(wl|eth|en)/i.test(name) ? 1 : 0);
      if (score > bestScore) { best = i.address; bestScore = score; }
    }
  }
  return best;
}

function answer(httpPort, udpPort = UDP_PORT) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', () => { try { sock.close(); } catch { /* finding the TV by hand still works */ } });
  sock.on('message', (msg, who) => {
    if (!msg.toString('utf8').startsWith(REQUEST)) return;
    sock.send(`${REPLY}${lanIPv4() || '0.0.0.0'} ${httpPort} Bike Ride TV`, who.port, who.address, () => {});
  });
  sock.bind(udpPort);
  sock.unref();
  return sock;
}

module.exports = { answer, lanIPv4, UDP_PORT, REQUEST, REPLY };
