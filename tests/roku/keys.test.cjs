// The Roku app's room cryptography (tv/roku/app/lib/bytes.brs, crypto.brs, and keys.brs), run
// in the simulator and held to the page's own code: the boxes and stream bodies here are
// sealed by web/js/crypto/keys.js and web/js/engine/seal.js, as a room's owner and a sharer
// seal them.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { run } = require('./brs.cjs');

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const random = (count) => crypto.randomBytes(count);
const answers = async (jobs, curve = false) =>
  (await run('keys', { jobs, curve })).map((line) => line.answer);
const page = () =>
  Promise.all([import('../../web/js/crypto/keys.js'), import('../../web/js/engine/seal.js')]);

// A Roku's key pair as Node makes it: the private number, and the public point as the server
// takes it.
function rokuPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { key: ecdh.getPrivateKey('hex').padStart(64, '0'), pub: ecdh.getPublicKey('base64url') };
}

test('bytes are read, written, and joined', async () => {
  const data = Buffer.from('f1e2d3c4b5a69788', 'hex');
  const [got] = await answers([{ op: 'bytes', data: hex(data) }]);
  assert.deepEqual(got, {
    u16: String(data.readUInt16BE(0)),
    u24: String(data.readUIntBE(2, 3)),
    u32: String(data.readUInt32BE(4)),
    u32le: String(data.readUInt32LE(4)),
    name: String(data.readUInt32LE(0)),
    word: String(data.readInt32BE(4)),
    put: `f1e2d3c4b5b5a69788b5a69788${hex([0xf1 ^ 0xb5, 0xe2 ^ 0xa6, 0xd3 ^ 0x97, 0xc4 ^ 0x88])}`,
    url: data.toString('base64url'),
    back: hex(data),
    same: true,
    other: false,
    joined: `f1e200${hex('hi')}9788`,
  });
});

test('hashes and derived keys are the ones OpenSSL makes', async () => {
  const key = random(32);
  const long = random(200);
  const data = random(333);
  const salt = random(32);
  const jobs = [
    { op: 'sha256', data: hex(data) },
    { op: 'sha256', data: '' },
    { op: 'hmac256', key: hex(key), data: hex(data) },
    { op: 'hmac256', key: hex(long), data: hex(data) },
    { op: 'hmacsha1', key: hex(key.subarray(0, 20)), data: hex(data) },
    { op: 'hkdf', secret: hex(key), salt: hex(salt), info: 'hywt-media/1|screen|m7' },
    { op: 'hkdf', secret: hex(key), salt: hex(Buffer.alloc(32)), info: 'hywt-auth/1' },
    { op: 'pbkdf2', password: 'correct horse', salt: 'hywt/1|ABCDEF', rounds: 1 },
    { op: 'pbkdf2', password: 'correct horse', salt: 'hywt/1|ABCDEF', rounds: 2 },
    { op: 'pbkdf2', password: 'p', salt: 'a salt that is longer than one block of the hash, so it is hashed in two', rounds: 777 },
  ];
  const got = await answers(jobs);
  const hmac = (name, k, d) => crypto.createHmac(name, k).update(d).digest('hex');
  const hkdf = (secret, s, info) => hex(crypto.hkdfSync('sha256', secret, s, info, 32));
  assert.deepEqual(got, [
    crypto.createHash('sha256').update(data).digest('hex'),
    crypto.createHash('sha256').digest('hex'),
    hmac('sha256', key, data),
    hmac('sha256', long, data),
    hmac('sha1', key.subarray(0, 20), data),
    hkdf(key, salt, 'hywt-media/1|screen|m7'),
    hkdf(key, Buffer.alloc(32), 'hywt-auth/1'),
    ...jobs.slice(7).map((job) =>
      crypto.pbkdf2Sync(job.password, job.salt, job.rounds, 32, 'sha256').toString('hex'),
    ),
  ]);
});

test('a password gives the server and the key exchange what the page gives them', async () => {
  const [keys] = await page();
  const theirs = await keys.passwordKeys('fm3k9qz2', 'QWERTY');
  const [got] = await answers([{ op: 'password', password: 'fm3k9qz2', room: 'QWERTY' }]);
  assert.deepEqual(got, { auth: theirs.auth, kex: hex(theirs.kex) });
});

test('AES-GCM opens what OpenSSL seals, and nothing that was changed', async () => {
  const seal = (size, extra, bits = 256) => {
    const key = random(bits / 8);
    const iv = random(12);
    const aad = random(extra);
    const plain = random(size);
    const cipher = crypto.createCipheriv(`aes-${bits}-gcm`, key, iv);
    cipher.setAAD(aad);
    const sealed = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    return { key, iv, aad, plain, sealed };
  };
  const job = ({ key, iv, aad, sealed }, op = 'gcm') => ({
    op,
    key: hex(key),
    iv: hex(iv),
    aad: hex(aad),
    sealed: hex(sealed),
  });
  const flipped = (bytes, at) => {
    const out = Buffer.from(bytes);
    out[at < 0 ? out.length + at : at] ^= 0x10;
    return out;
  };
  const good = [
    seal(0, 0),
    seal(0, 3),
    seal(1, 3),
    seal(15, 16),
    seal(16, 17),
    seal(17, 0),
    seal(250, 61),
    seal(100, 3, 128),
  ];
  const one = seal(40, 3);
  const bad = [
    { ...one, sealed: flipped(one.sealed, 0) },
    { ...one, sealed: flipped(one.sealed, 39) },
    { ...one, sealed: flipped(one.sealed, -1) },
    { ...one, sealed: flipped(one.sealed, -16) },
    { ...one, aad: flipped(one.aad, 1) },
    { ...one, aad: one.aad.subarray(0, 2) },
    { ...one, iv: flipped(one.iv, 11) },
    { ...one, key: flipped(one.key, 5) },
    { ...one, sealed: one.sealed.subarray(0, 55) },
    { ...one, sealed: one.sealed.subarray(0, 15) },
    { ...one, iv: one.iv.subarray(0, 11) },
  ];
  const got = await answers([
    ...good.map((each) => job(each)),
    ...bad.map((each) => job(each)),
    ...good.map((each) => job(each, 'plain')),
    // Unchecked, a changed tag or header goes unseen.
    job({ ...one, sealed: flipped(one.sealed, -1), aad: Buffer.alloc(0) }, 'plain'),
  ]);
  const plain = good.map((each) => hex(each.plain));
  assert.deepEqual(got.slice(0, good.length), plain);
  assert.deepEqual(got.slice(good.length, good.length + bad.length), bad.map(() => null));
  assert.deepEqual(got.slice(good.length + bad.length), [...plain, hex(one.plain)]);
});

test('its own key pair is a real one, and new each time', async () => {
  const got = await answers(
    [
      { op: 'identity', key: '' },
      { op: 'identity', key: '' },
      { op: 'random', count: 70 },
      { op: 'random', count: 70 },
    ],
    true,
  );
  for (const { key, pub } of got.slice(0, 2)) {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(key, 'hex'));
    assert.equal(pub, ecdh.getPublicKey('base64url'));
  }
  assert.notEqual(got[0].key, got[1].key);
  assert.equal(got[2].length, 140);
  assert.notEqual(got[2], got[3]);
  assert.notEqual(got[2].slice(0, 64), got[2].slice(64, 128), 'each 32 bytes are their own');
});

test('it opens the key boxes a room\'s owner seals', async () => {
  const [keys] = await page();
  const owner = await keys.newIdentity();
  const roku = rokuPair();
  const room = 'ABCDEF';
  const ids = [1, 2147483648, 4294967295];
  const secrets = ids.map(() => random(32));
  const kex = random(32);
  const payload = {
    epoch: 7,
    current: ids[2],
    kex: keys.toBase64(kex),
    keys: ids.map((id, i) => [id, keys.toBase64(secrets[i])]),
  };
  const opened = {
    epoch: 7,
    current: String(ids[2]),
    kex: hex(kex),
    keys: Object.fromEntries(ids.map((id, i) => [String(id), hex(secrets[i])])),
  };
  const sealed = (salt, to = roku.pub, from = 'm1', toId = 'm9', inRoom = room) =>
    keys.sealBox(owner, to, inRoom, from, toId, salt, payload);
  const job = (text, over = {}) => ({
    op: 'box',
    key: roku.key,
    theirs: owner.pub,
    room,
    sender: 'm1',
    receiver: 'm9',
    kex: hex(keys.OPEN_KEX),
    secrets: {},
    text,
    ...over,
  });
  const open = await sealed({ kex: keys.OPEN_KEX });
  const locked = await sealed({ kex });
  const rekey = await sealed({ id: ids[1], secret: secrets[1] });
  const held = { secrets: { [String(ids[1])]: hex(secrets[1]) } };
  const changed = (text, at) => {
    const box = Buffer.from(text, 'base64url');
    box[at < 0 ? box.length + at : at] ^= 1;
    return box.toString('base64url');
  };
  const other = rokuPair();
  const got = await answers(
    [
      job(open),
      job(locked, { kex: hex(kex) }),
      job(rekey, held),
      // What must not open: the wrong salt, another room or member, a changed or cut box, a
      // box for someone else, a sender whose key is no point, and a kind nobody seals.
      job(locked),
      job(rekey),
      job(rekey, { secrets: { [String(ids[1])]: hex(secrets[0]) } }),
      job(open, { room: 'ABCDEG' }),
      job(open, { sender: 'm2' }),
      job(open, { receiver: 'm8' }),
      job(changed(open, 20)),
      job(changed(open, -1)),
      job(changed(open, 6)),
      job(changed(open, 0)),
      job(Buffer.from(open, 'base64url').subarray(0, 33).toString('base64url')),
      job(open, { key: other.key }),
      job(open, { theirs: changed(owner.pub, 40) }),
      job(open, { theirs: owner.pub.slice(0, 40) }),
      job(Buffer.concat([Buffer.from([2]), random(60)]).toString('base64url')),
    ],
    true,
  );
  assert.deepEqual(got.slice(0, 3), [opened, opened, opened]);
  assert.deepEqual(got.slice(3), Array(15).fill(null));
});

test('it opens the stream bodies a sharer seals', async () => {
  const [keys, { sealKit }] = await page();
  const secret = random(32);
  const ids = [4294967295, 77];
  const media = await keys.mediaKey(secret, 'screen', 'm12');
  const kit = sealKit();
  kit.set([
    [ids[0], keys.toBase64(media)],
    [ids[1], keys.toBase64(random(32))],
  ]);
  const aad = Uint8Array.of(2, 2, 9);
  const plain = random(5000);
  const body = Buffer.from(await kit.seal(ids[0], aad, plain));
  const sound = Buffer.from(await kit.seal(ids[1], Uint8Array.of(2, 3, 0), random(1)));
  const spoiled = Buffer.from(body);
  spoiled[2000] ^= 4;
  const job = (over) => ({ op: 'body', key: hex(media), aad: hex(aad), body: hex(body), check: true, ...over });
  const got = await answers([
    { op: 'mediakey', secret: hex(secret), kind: 'screen', sharer: 'm12' },
    job({}),
    job({ check: false }),
    job({ aad: '020201' }),
    job({ aad: '020201', check: false }),
    job({ body: hex(spoiled) }),
    job({ body: hex(sound) }),
    job({ body: hex(body.subarray(0, 31)) }),
  ]);
  assert.equal(got[0], hex(media));
  const name = String(ids[0]);
  assert.deepEqual(got.slice(1), [
    { name, plain: hex(plain) },
    { name, plain: hex(plain) },
    { name, plain: null },
    { name, plain: hex(plain) },
    { name, plain: null },
    { name: String(ids[1]), plain: null },
    { name: '', plain: null },
  ]);
});
