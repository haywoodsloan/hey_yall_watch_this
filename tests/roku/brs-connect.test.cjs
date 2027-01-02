// The Roku app's own side of a pair connection, against real Chromium: the BrightScript in
// tv/roku/app/lib, run in the simulator (brs.cjs), finds the route, makes the DTLS handshake
// as the client, and carries data channels. These are connect.test.cjs's tests, which hold
// the stand-in (tv/roku/ref) to the same. One script holds every connection of this file, as
// one app holds every connection of a room.
//
// The simulator is not a Roku, so nothing here says how fast a Roku is.
// Run with `node --test tests/roku/brs-connect.test.cjs`.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { after, before, test } = require('node:test');
const { launch, mark, open, trickle, until } = require('./helpers.cjs');
const { rig, rough } = require('./brs-peer.cjs');

// The site gives a pair this long to connect (`CONNECT_MS` in peers.js).
const CONNECT_MS = 7000;
let browser, plain, kit;
const links = new Set();

before(async () => {
  [browser, plain, kit] = await Promise.all([launch(), launch(true), rig({ spares: 3 })]);
});
after(async () => {
  for (const link of links) link.close();
  await Promise.all([browser.close(), plain.close(), kit.stop()]);
});

// The script and a page, connected: the page offers unless `offers` says the script does.
// Returns them with the script's view of the channels the page opened. `harsh` is a rough
// link between them.
const pair = async ({ offers = false, harsh, from = browser } = {}) => {
  const page = await open(from);
  const theirs = new Map();
  const waiting = new Map();
  const peer = kit.peer({
    onChannel: (channel) => {
      theirs.set(channel.label, channel);
      if (waiting.has(channel.label)) waiting.get(channel.label)(channel);
    },
  });
  const link = harsh ? await rough(kit.port, harsh) : null;
  if (link) links.add(link);
  const through = (sdp) => (link ? link.through(sdp) : sdp);
  const started = Date.now();
  if (offers) {
    const answer = await page.evaluate((sdp) => window.rig.answer(sdp), through(await peer.offer()));
    assert.equal(await peer.accept(answer), true);
  } else {
    const answer = await peer.answer(await page.evaluate(() => window.rig.offer()));
    assert.notEqual(answer, '');
    await page.evaluate((sdp) => window.rig.accept(sdp), through(answer));
  }
  // Over a rough link the script hears of the page only through the relay.
  const stop = link ? () => {} : trickle(page, peer);
  const late = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error('no connection')), CONNECT_MS);
  });
  const mine = await Promise.race([peer.open('roku'), late]);
  const took = Date.now() - started;
  // The page's end is up a moment after the script's, or longer after over a rough link.
  await until(
    () =>
      page.evaluate(
        (label) => window.rig.channels[label] && window.rig.channels[label].readyState === 'open',
        offers ? 'roku' : 'hywt',
      ),
    CONNECT_MS,
    "the page's end",
  );
  const channel = (label) =>
    theirs.get(label) || new Promise((resolve) => waiting.set(label, resolve));
  const close = async () => {
    stop();
    peer.close();
    await page.close();
    if (link) {
      link.close();
      links.delete(link);
    }
  };
  return { page, peer, mine, channel, took, counts: link && link.counts, close };
};
const heard = (page, label) => page.evaluate((name) => window.rig.heard[name] || [], label);

// What the script says of message `n` as `pour` makes it, at `size` bytes.
const poured = (n, size) => {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt32BE(n, 0);
  for (let i = 4; i < size; i++) bytes[i] = (n * 31 + i * 7) & 255;
  return {
    size,
    head: bytes.subarray(0, 4).toString('hex'),
    sha: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
};

test('a page offers as the site does, and the script answers', async () => {
  const { page, mine, channel, took, close } = await pair();
  assert.ok(took < CONNECT_MS / 2, `connecting took ${took} ms`);
  const control = await channel('hywt');
  assert.equal(control.ordered, true);

  // Both ways on the page's channel and on one the script opened, as text and as bytes.
  const bytes = Uint8Array.from({ length: 5000 }, (_, i) => i % 253);
  control.send('from the Roku');
  control.send(bytes);
  control.send('');
  mine.send('on its own channel');
  await page.evaluate(() => {
    window.rig.channels.hywt.send('from the page');
    window.rig.channels.hywt.send(new Uint8Array(70000).fill(9));
    window.rig.channels.hywt.send('');
    window.rig.channels.hywt.send(new Uint8Array(0));
  });
  await until(
    async () =>
      (await heard(page, 'hywt')).length === 3 &&
      (await heard(page, 'roku')).length === 1 &&
      control.heard.length === 4,
    5000,
    'the messages',
  );
  assert.deepEqual(await heard(page, 'hywt'), ['from the Roku', mark(bytes), '']);
  assert.deepEqual(await heard(page, 'roku'), ['on its own channel']);
  assert.equal(control.heard[0], 'from the page');
  assert.equal(mark(control.heard[1]), mark(new Uint8Array(70000).fill(9)));
  assert.equal(control.heard[2], '');
  assert.equal(control.heard[3].length, 0);

  // The page's voice transceiver is not one a call can use, so the page treats the Roku as a
  // page from before call audio and sends every voice on its stream.
  assert.notEqual(
    await page.evaluate(() => window.rig.pc.getTransceivers()[0].currentDirection),
    'sendrecv',
  );
  await close();
});

test('the script offers, and a page answers', async () => {
  const { page, mine, took, close } = await pair({ offers: true });
  assert.ok(took < CONNECT_MS / 2, `connecting took ${took} ms`);
  mine.send('hello');
  await page.evaluate(() => window.rig.pc.createDataChannel('late'));
  await until(async () => (await heard(page, 'roku')).length === 1, 5000, 'the message');
  await page.evaluate(() => window.rig.channels.roku.send('hello back'));
  await until(() => mine.heard.length === 1, 5000, 'the answer');
  assert.equal(mine.heard[0], 'hello back');
  await close();
});

test('a page that shows its addresses connects as well', async () => {
  for (const offers of [false, true]) {
    const { mine, took, close } = await pair({ offers, from: plain });
    assert.ok(took < CONNECT_MS, `connecting took ${took} ms`);
    assert.equal(mine.open, true);
    await close();
  }
});

test('two pages at once each keep their own connection', async () => {
  const [one, two] = await Promise.all([pair(), pair({ offers: true })]);
  const control = await one.channel('hywt');
  control.send('to the first');
  two.mine.send('to the second');
  await one.page.evaluate(() => window.rig.channels.hywt.send('from the first'));
  await two.page.evaluate(() => window.rig.channels.roku.send('from the second'));
  await until(
    async () =>
      (await heard(one.page, 'hywt')).length === 1 &&
      (await heard(two.page, 'roku')).length === 1 &&
      control.heard.length === 1 &&
      two.mine.heard.length === 1,
    5000,
    'the messages',
  );
  assert.deepEqual(await heard(one.page, 'hywt'), ['to the first']);
  assert.deepEqual(await heard(two.page, 'roku'), ['to the second']);
  assert.deepEqual(control.heard, ['from the first']);
  assert.deepEqual(two.mine.heard, ['from the second']);

  // One leaves, and the other carries on.
  await one.close();
  two.mine.send('still here');
  await until(async () => (await heard(two.page, 'roku')).length === 2, 5000, 'the message');
  await two.close();
});

test('a stream of messages arrives whole and in order', async () => {
  const { page, channel, close } = await pair();
  const control = await channel('hywt');
  await control.digest();
  const started = Date.now();
  await page.evaluate(() => window.rig.pour('hywt', 3000, 1200));
  await until(() => control.heard.length >= 3000, 40000, 'the stream');
  const kbps = Math.round((3000 * 1200 * 8) / (Date.now() - started));
  assert.equal(control.heard.length, 3000);
  control.heard.forEach((told, n) => assert.deepEqual(told, poured(n, 1200), `message ${n}`));
  console.log(`the simulator took the stream at ${kbps} kbps`);
  assert.ok(kbps > 1000, `only ${kbps} kbps`);
  await close();
});

test('a rough link loses nothing of an ordered channel', async () => {
  for (const offers of [false, true]) {
    const { page, mine, channel, counts, close } = await pair({
      offers,
      harsh: { loss: 0.05, late: 0.05, seed: offers ? 7 : 3 },
    });
    const label = offers ? 'roku' : 'hywt';
    const control = offers ? mine : await channel('hywt');
    await control.digest();
    await page.evaluate((name) => window.rig.pour(name, 600, 3000), label);
    for (let n = 0; n < 40; n++) control.send(`report ${n}`);
    await until(() => control.heard.length >= 600, 40000, 'the stream');
    control.heard.forEach((told, n) => assert.deepEqual(told, poured(n, 3000), `message ${n}`));
    await until(async () => (await heard(page, label)).length >= 40, 15000, 'the reports');
    assert.deepEqual(
      await heard(page, label),
      Array.from({ length: 40 }, (_, n) => `report ${n}`),
    );
    assert.ok(counts.lost > 50, 'the link was rough');
    await close();
  }
});

test("the script's first message never reaches a page before its link is up", async () => {
  // Nearly every packet late, so the script's COOKIE_ACK often comes after the message that
  // opens its channel. A page handed that message first sees the channel open, go back to
  // connecting, and open again a second later.
  for (let n = 0; n < 6; n++) {
    const { page, close } = await pair({
      offers: true,
      harsh: { late: 0.9, lateMs: 40, seed: 11 + n },
    });
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert.equal(await page.evaluate(() => window.rig.opened.roku), 1, `connection ${n}`);
    assert.equal(await page.evaluate(() => window.rig.channels.roku.readyState), 'open');
    await close();
  }
});

test('a lane that gives up its late messages brings the rest whole', async () => {
  const { page, channel, close } = await pair({ harsh: { loss: 0.1, seed: 5 } });
  const control = await channel('hywt');
  await page.evaluate(() => {
    window.rig.keep(
      window.rig.pc.createDataChannel('lane', { ordered: false, maxPacketLifeTime: 150 }),
    );
  });
  const lane = await channel('lane');
  assert.equal(lane.ordered, false);
  await lane.digest();
  // Less in a second than the stand-in is given: the simulator takes some 6 Mbps at most.
  await page.evaluate(() => window.rig.pour('lane', 400, 3000, 10));
  // The reliable channel still works behind everything the lane gave up.
  await page.evaluate(() => window.rig.channels.hywt.send('after the lane'));
  await until(() => control.heard.includes('after the lane'), 20000, 'the channel behind the lane');
  const seen = new Set();
  for (const told of lane.heard) {
    const n = Number.parseInt(told.head, 16);
    assert.deepEqual(told, poured(n, 3000), `message ${n}`);
    assert.ok(!seen.has(n), `message ${n} came twice`);
    seen.add(n);
  }
  console.log(`${seen.size} of the lane's 400 messages came`);
  assert.ok(seen.size > 200 && seen.size <= 400, `${seen.size} of 400 came`);
  await close();
});

test('a channel closes from either end', async () => {
  const { page, mine, channel, close } = await pair();
  const control = await channel('hywt');
  let closed = false;
  control.onclose = () => {
    closed = true;
  };
  await page.evaluate(() => window.rig.channels.hywt.close());
  await until(() => closed, 5000, "the page's close");
  await until(() => page.evaluate(() => window.rig.closed.hywt === true), 5000, 'the close');

  mine.close();
  await until(
    () => page.evaluate(() => window.rig.closed.roku === true),
    5000,
    "the script's close",
  );

  // The connection is still good for new channels after both.
  await page.evaluate(() => window.rig.keep(window.rig.pc.createDataChannel('again')));
  const again = await channel('again');
  again.send('still here');
  await until(async () => (await heard(page, 'again')).length === 1, 5000, 'the message');
  await close();
});

test('the page learns at once that the script left', async () => {
  const { page, peer, close } = await pair();
  peer.close();
  await until(() => page.evaluate(() => window.rig.closed.hywt === true), 3000, 'the page');
  await close();
});

test("an idle connection stays up past the browser's checks", { timeout: 60000 }, async () => {
  const { page, mine, close } = await pair();
  await new Promise((resolve) => setTimeout(resolve, 35000));
  assert.equal(await page.evaluate(() => window.rig.pc.connectionState), 'connected');
  mine.send('awake');
  await until(async () => (await heard(page, 'roku')).length === 1, 5000, 'the message');
  await close();
});
