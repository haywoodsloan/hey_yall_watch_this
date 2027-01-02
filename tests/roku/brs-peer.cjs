// The Roku app's own connection code (tv/roku/app/lib, BrightScript) in the simulator, held
// from a test as the stand-in's `Peer` is (tv/roku/ref/peer.mjs): one script holds every
// connection of a test, as one app does, and the test speaks to it over a WebSocket.
const http = require('node:http');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const os = require('node:os');
const { start } = require('./brs.cjs');

// A WebSocket server for one client, just enough for lines of text each way.
const listen = (host = '127.0.0.1') =>
  new Promise((resolve) => {
    const server = http.createServer();
    const link = { server, socket: null, onText: () => {}, onOpen: () => {} };
    link.send = (text) => {
      const body = Buffer.from(text);
      const head =
        body.length < 126
          ? Buffer.from([0x81, body.length])
          : body.length < 65536
            ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
            : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.alloc(4)]);
      if (body.length >= 65536) head.writeUInt32BE(body.length, 6);
      link.socket.write(Buffer.concat([head, body]));
    };
    server.on('upgrade', (request, socket) => {
      const accept = crypto
        .createHash('sha1')
        .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      link.socket = socket;
      let held = Buffer.alloc(0);
      let parts = [];
      socket.on('data', (chunk) => {
        held = Buffer.concat([held, chunk]);
        for (;;) {
          if (held.length < 2) return;
          let size = held[1] & 127;
          let at = 2;
          if (size === 126) {
            if (held.length < 4) return;
            size = held.readUInt16BE(2);
            at = 4;
          } else if (size === 127) {
            if (held.length < 10) return;
            size = held.readUInt32BE(6);
            at = 10;
          }
          const masked = held[1] & 128;
          if (held.length < at + (masked ? 4 : 0) + size) return;
          const mask = masked ? held.subarray(at, at + 4) : null;
          at += masked ? 4 : 0;
          const body = Buffer.from(held.subarray(at, at + size));
          if (mask) for (let i = 0; i < size; i++) body[i] ^= mask[i & 3];
          const opcode = held[0] & 15;
          const last = held[0] & 128;
          held = held.subarray(at + size);
          if (opcode === 8) return void socket.end();
          if (opcode > 2) continue;
          parts.push(body);
          if (!last) continue;
          const text = Buffer.concat(parts).toString();
          parts = [];
          link.onText(text);
        }
      });
      socket.on('error', () => {});
      link.onOpen();
    });
    server.listen(0, host, () => resolve(link));
  });

// This machine's IPv4 addresses, as the stand-in offers them.
const addresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((address) => address.family === 'IPv4')
    .map((address) => address.address);

// A rough link between a page and the script, for one connection: a relay on this machine
// that loses `loss` of the packets either way and brings `late` of them up to `lateMs` after
// the ones behind them, the same on every run. Each address the page sends from gets a port
// of its own toward the script, as behind a router. `through(sdp)` makes a description of
// the script's name the relay's address in place of its own.
async function rough(port, { loss = 0, late = 0, lateMs = 30, seed = 1 } = {}) {
  const outer = dgram.createSocket('udp4');
  await new Promise((resolve) => outer.bind(0, '127.0.0.1', resolve));
  const counts = { sent: 0, lost: 0 };
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let closed = false;
  const pass = (send) => {
    counts.sent += 1;
    if (random() < loss) return void (counts.lost += 1);
    if (random() < late) return void setTimeout(() => closed || send(), random() * lateMs);
    send();
  };
  const inner = new Map();
  outer.on('message', (bytes, from) => {
    const name = `${from.address}:${from.port}`;
    if (!inner.has(name)) {
      const socket = dgram.createSocket('udp4');
      socket.bind(0, '127.0.0.1');
      socket.on('message', (back) => pass(() => outer.send(back, from.port, from.address)));
      inner.set(name, socket);
    }
    pass(() => inner.get(name).send(bytes, port, '127.0.0.1'));
  });
  const line = `a=candidate:1 1 udp 2130706431 127.0.0.1 ${outer.address().port} typ host`;
  const through = (sdp) => {
    let named = false;
    return sdp
      .split('\r\n')
      .filter((text) => {
        if (!text.startsWith('a=candidate:')) return true;
        const first = !named;
        named = true;
        return first;
      })
      .map((text) => (text.startsWith('a=candidate:') ? line : text))
      .join('\r\n');
  };
  const close = () => {
    closed = true;
    outer.close();
    for (const socket of inner.values()) socket.close();
  };
  return { counts, through, close };
}

// Starts the script. `spares` is how many handshakes' keys it makes before anything else, as
// the app does while it waits for a room.
async function rig({ spares = 1 } = {}) {
  const link = await listen();
  const run = start('peer', {
    control: `ws://127.0.0.1:${link.server.address().port}/`,
    addresses: addresses(),
    spares,
  });
  const peers = new Map();
  const channels = new Map();
  let count = 0;
  let ready;
  const opened = new Promise((resolve, reject) => {
    ready = resolve;
    run.done.then(() => reject(new Error('the script ended')), reject);
  });
  opened.catch(() => {});
  const ask = (asked) => link.send(JSON.stringify(asked));

  link.onText = (text) => {
    const told = JSON.parse(text);
    const peer = peers.get(told.peer);
    if (told.event === 'ready') ready(told);
    else if (told.event === 'sdp') peer.sdp(told.sdp);
    else if (told.event === 'accepted') peer.accepted(told.ok);
    else if (told.event === 'state') {
      peer.state = told.state;
      peer.onState(told.state);
      if (told.state === 'connected') for (const open of peer.waiting.splice(0)) open();
    } else if (told.event === 'channel') {
      const channel = {
        id: told.channel,
        label: told.label,
        ordered: told.ordered,
        open: true,
        heard: [],
        onmessage: null,
        onclose: () => {},
        send: (message) =>
          ask(
            typeof message === 'string'
              ? { op: 'say', channel: told.channel, text: message }
              : { op: 'say', channel: told.channel, hex: Buffer.from(message).toString('hex') },
          ),
        close: () => ask({ op: 'shut', channel: told.channel }),
        // Once this settles, bytes that come are given as {size, head, sha} and not whole.
        digest: () =>
          new Promise((resolve) => {
            channel.digesting = resolve;
            ask({ op: 'digest', channel: told.channel });
          }),
      };
      channels.set(told.channel, channel);
      if (told.mine) peer.mine.shift()(channel);
      else peer.onChannel(channel);
    } else if (told.event === 'message') {
      const channel = channels.get(told.channel);
      const message =
        told.text !== undefined
          ? told.text
          : told.hex !== undefined
            ? Buffer.from(told.hex, 'hex')
            : { size: told.size, head: told.head, sha: told.sha };
      if (channel.onmessage) channel.onmessage(message);
      else channel.heard.push(message);
    } else if (told.event === 'digest') channels.get(told.channel).digesting();
    else if (told.event === 'closed') {
      const channel = channels.get(told.channel);
      channel.open = false;
      channel.onclose();
    }
  };

  const { candidates, fingerprint } = await opened;
  const port = Number(candidates[0].split(' ')[5]);

  // A connection, with the stand-in's methods. What the stand-in answers at once, this one
  // answers in a promise.
  const peer = ({ onChannel = () => {}, onState = () => {} } = {}) => {
    const name = `p${++count}`;
    const held = { name, state: 'new', waiting: [], mine: [], onChannel, onState };
    peers.set(name, held);
    const said = () => new Promise((resolve) => (held.sdp = resolve));
    held.offer = () => {
      ask({ op: 'offer', peer: name });
      return said();
    };
    held.answer = (sdp) => {
      ask({ op: 'answer', peer: name, sdp });
      return said();
    };
    held.accept = (sdp) => {
      ask({ op: 'accept', peer: name, sdp });
      return new Promise((resolve) => (held.accepted = resolve));
    };
    held.candidate = (line) => ask({ op: 'candidate', peer: name, line });
    held.open = (label, ordered = true) =>
      new Promise((resolve) => {
        const open = () => {
          held.mine.push(resolve);
          ask({ op: 'open', peer: name, label, ordered });
        };
        if (held.state === 'connected') open();
        else held.waiting.push(open);
      });
    held.close = () => ask({ op: 'close', peer: name });
    return held;
  };

  const stop = async () => {
    if (!run.ended) ask({ op: 'quit' });
    await Promise.race([run.done, new Promise((resolve) => setTimeout(resolve, 2000))]).catch(
      () => {},
    );
    await run.stop();
    link.server.close();
    if (link.socket) link.socket.destroy();
  };
  return { peer, candidates, fingerprint, port, run, stop };
}

module.exports = { addresses, listen, rig, rough };
