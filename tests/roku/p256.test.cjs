// The Roku app's P-256 arithmetic (tv/roku/app/lib/p256.brs and field.brs), run in the
// simulator and held to Node's own: whole-number arithmetic for the fields, and OpenSSL for key
// pairs, shared secrets, and signatures.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { run } = require('./brs.cjs');

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const R = 1n << 280n;
// What a field's functions take: any number below this.
const TOP = 1n << 262n;

const hex = (n, digits = 64) => n.toString(16).padStart(digits, '0');
const big = (text) => BigInt(`0x${text}`);
const random = (below) => big(crypto.randomBytes(40).toString('hex')) % below;
const answers = async (jobs) => (await run('p256', { jobs })).map((line) => line.answer);

// A key pair of Node's: the private number and the public point, both in hexadecimal.
function pair(key = hex(1n + random(N - 1n))) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(key, 'hex'));
  return { key, pub: ecdh.getPublicKey('hex').slice(2), ecdh };
}

const b64 = (text) => Buffer.from(text, 'hex').toString('base64url');
const jwk = (pub, key) => ({
  kty: 'EC',
  crv: 'P-256',
  x: b64(pub.slice(0, 64)),
  y: b64(pub.slice(64)),
  ...(key ? { d: b64(key) } : {}),
});

test('the written-out arithmetic is what its generator writes', async () => {
  const { source } = await import('../../tv/roku/tools/field.mjs');
  const file = path.join(__dirname, '..', '..', 'tv', 'roku', 'app', 'lib', 'field.brs');
  assert.equal(fs.readFileSync(file, 'utf8'), source(), 'run node tv/roku/tools/field.mjs');
});

// How large each number in one of p256.brs's functions can get, read off its source: a
// product is below the prime plus a little, a sum is the sum, and a difference adds its
// multiple of the prime. Fails where a subtraction could take away more than it adds, or a
// product is given more than it takes. The simulator can't show either: it carries on with a
// negative number, and whether a Roku does is unknown.
function bounds(source, name, start) {
  const body = source.match(new RegExp(`\nfunction ${name}\\(.*?\n(.*?)\nend function`, 's'))[1];
  const known = new Map(Object.entries(start));
  let out = null;
  // The value of the expression a text begins with, or null for what is not a number.
  const value = (text) => {
    let at = 0;
    const expression = () => {
      const word = /^[\w.]+(\[\d+\])?|^"[^"]*"/.exec(text.slice(at));
      assert.ok(word, `${name}: can't read ${text}`);
      at += word[0].length;
      if (text[at] !== '(') return known.get(word[0]) ?? null;
      at += 1;
      const args = [];
      while (text[at] !== ')') {
        args.push(expression());
        if (text.startsWith(', ', at)) at += 2;
      }
      at += 1;
      const fn = word[0];
      if (fn === 'BigFromHex') return 1n << 256n;
      if (!/^Fp/.test(fn)) return null;
      for (const arg of args) assert.ok(arg !== null, `${name}: ${text} has an unknown number`);
      const [a, b = a] = args;
      if (fn === 'FpAdd') return a + b;
      if (fn === 'FpMul' || fn === 'FpSqr') {
        assert.ok(a <= TOP && b <= TOP, `${name}: ${text} is given too much`);
        return P + ((a * b) >> 280n) + 1n;
      }
      const times = BigInt(/^FpSub(\d+)$/.exec(fn)[1]);
      assert.ok(b <= times * P, `${name}: ${text} can go below zero`);
      return a + times * P;
    };
    return expression();
  };
  for (const line of body.split('\n').map((each) => each.trim())) {
    const set = /^(\w+) = (.+)$/.exec(line);
    const given = /^return \[(.+)\]$/.exec(line);
    if (set) known.set(set[1], value(set[2]));
    else if (given) out = given[1].split(', ').map((each) => value(each));
    else if (line.startsWith('if ')) {
      for (const part of line.slice(3, line.indexOf(' then')).split(/ (?:or|and) /)) {
        value(part.replace(/^not /, ''));
      }
    } else {
      assert.match(line, /^('.*|end if|return (invalid|p|q))?$/, `${name}: can't read ${line}`);
    }
  }
  return out;
}

test('no number in the curve\'s arithmetic outgrows what it is given to', () => {
  const file = path.join(__dirname, '..', '..', 'tv', 'roku', 'app', 'lib', 'p256.brs');
  const source = fs.readFileSync(file, 'utf8');
  // What p256.brs says of a point: x and y below 17.01 primes, z below 5.01.
  const xy = (P * 1701n) / 100n;
  const z = (P * 501n) / 100n;
  const fits = (name, start) => {
    const [x3, y3, z3] = bounds(source, name, start);
    assert.ok(x3 <= xy && y3 <= xy && z3 <= z, `${name} makes a point that is too large`);
  };
  const constants = { 'f.r2': P, 'f.one': P, 'c.b': P + 1n };
  fits('P256Point', constants);
  fits('P256Double', { 'point[0]': xy, 'point[1]': xy, 'point[2]': z });
  fits('P256Add', { 'p[0]': xy, 'p[1]': xy, 'p[2]': z, 'q[0]': xy, 'q[1]': xy, 'q[2]': z });
  // The check itself: a subtraction that adds too little is found.
  const wrong = source.replace('x3 = FpSub16(FpSqr(alpha)', 'x3 = FpSub2(FpSqr(alpha)');
  assert.notEqual(wrong, source);
  assert.throws(
    () => bounds(wrong, 'P256Double', { 'point[0]': xy, 'point[1]': xy, 'point[2]': z }),
    /can go below zero/,
  );
});

test('the fields multiply, add, and subtract as whole numbers do', async () => {
  const jobs = [];
  const edges = (n) => [0n, 1n, n - 1n, n, n + 1n, 2n * n, TOP - 1n, R % n];
  for (const [prefix, n] of [
    ['Fp', P],
    ['Fn', N],
  ]) {
    const some = [...edges(n), ...Array.from({ length: 12 }, () => random(TOP))];
    for (const a of some) {
      jobs.push({ op: `${prefix}Sqr`, n, a });
      for (const b of [some[0], some[2], some[6], random(TOP), random(n)]) {
        jobs.push({ op: `${prefix}Mul`, n, a, b });
      }
    }
  }
  for (let i = 0; i < 20; i++) jobs.push({ op: 'FpAdd', a: random(TOP), b: random(TOP) });
  jobs.push({ op: 'FpAdd', a: TOP - 1n, b: TOP - 1n }, { op: 'FpAdd', a: 0n, b: 0n });
  for (const times of [2n, 16n, 32n]) {
    const most = times * P - 1n;
    for (const [a, b] of [
      [0n, most],
      [0n, 0n],
      [TOP - 1n, most],
      [TOP - 1n, 0n],
      [1n, 1n << 252n],
      [(1n << 252n) - 1n, (1n << 252n) + 1n],
      ...Array.from({ length: 12 }, () => [random(TOP), random(most)]),
    ]) {
      jobs.push({ op: `FpSub${times}`, times, a, b });
    }
  }

  const got = await answers(
    jobs.map(({ op, a, b }) => ({ op, a: hex(a, 70), ...(b === undefined ? {} : { b: hex(b, 70) }) })),
  );
  assert.equal(got.length, jobs.length);
  jobs.forEach(({ op, n, times, a, b }, i) => {
    const out = big(got[i]);
    const what = `${op}(${hex(a, 70)}, ${b === undefined ? '' : hex(b, 70)})`;
    if (op === 'FpAdd') return assert.equal(out, a + b, what);
    if (times) return assert.equal(out, a + times * P - b, what);
    // A product: the right number in the field, and below 1.01 times the modulus.
    const other = op.endsWith('Sqr') ? a : b;
    assert.equal((out * R) % n, (a * other) % n, what);
    assert.ok(out < n + n / 100n, `${what} is too large`);
  });
});

test('telling zero, and the one number for all that are equal', async () => {
  const cases = [
    [0n, true],
    [P, true],
    [2n * P, true],
    [37n * P, true],
    [1n, false],
    [P - 1n, false],
    [P + 1n, false],
    [P + (1n << 28n), false],
    [random(TOP), false],
  ];
  const got = await answers([
    ...cases.map(([a]) => ({ op: 'zero', a: hex(a, 70) })),
    ...cases.map(([a]) => ({ op: 'canon', a: hex(a, 70) })),
  ]);
  cases.forEach(([a, zero], i) => {
    assert.equal(got[i], zero, `zero(${hex(a, 70)})`);
    assert.equal(big(got[cases.length + i]), a % P, `canon(${hex(a, 70)})`);
  });
});

test('key pairs and shared secrets are the ones OpenSSL makes', async () => {
  const keys = [
    hex(1n),
    hex(2n),
    hex(17n),
    hex(N - 1n),
    hex(1n << 255n),
    hex(0xf0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0fn),
    pair().key,
    pair().key,
  ];
  const ours = [pair(), pair(), pair(keys[3])];
  const theirs = [pair(), pair(), pair(hex(2n))];
  const got = await answers([
    ...keys.map((key) => ({ op: 'public', key })),
    ...ours.map(({ key }, i) => ({ op: 'shared', key, theirs: theirs[i].pub })),
    ...[hex(0n), hex(N), hex(N + 1n), hex(N - 1n), hex(1n)].map((key) => ({ op: 'valid', key })),
  ]);
  keys.forEach((key, i) => assert.equal(got[i], pair(key).pub, `the public key of ${key}`));
  ours.forEach(({ ecdh }, i) => {
    const shared = ecdh.computeSecret(Buffer.from(`04${theirs[i].pub}`, 'hex')).toString('hex');
    assert.equal(got[keys.length + i], shared, `shared secret ${i}`);
  });
  assert.deepEqual(got.slice(keys.length + ours.length), [false, false, false, true, true]);
});

test('a point that is not on the curve is turned away', async () => {
  const { key } = pair();
  const { pub } = pair();
  const x = pub.slice(0, 64);
  const y = pub.slice(64);
  const bad = [
    x + hex(big(y) ^ 1n),
    hex(big(x) ^ (1n << 200n)) + y,
    hex(0n) + hex(0n),
    // The same point with a coordinate written past the prime.
    hex(P) + y,
    x + hex(P + 1n),
    pub.slice(2),
    `${pub}00`,
  ];
  const got = await answers([
    ...bad.map((theirs) => ({ op: 'shared', key, theirs })),
    { op: 'shared', key, theirs: x + hex(P - big(y)) },
  ]);
  assert.deepEqual(got.slice(0, bad.length), bad.map(() => null));
  assert.equal(typeof got[bad.length], 'string', 'the opposite point is on the curve');
});

test('adding a point to itself, to its opposite, and to another', async () => {
  const a = pair();
  const b = pair();
  const opposite = a.pub.slice(0, 64) + hex(P - big(a.pub.slice(64)));
  const got = await answers([
    { op: 'add', p: a.pub, q: a.pub },
    { op: 'add', p: a.pub, q: opposite },
    { op: 'add', p: a.pub, q: b.pub },
    { op: 'add', p: b.pub, q: a.pub },
  ]);
  assert.equal(got[0], pair(hex((2n * big(a.key)) % N)).pub);
  assert.equal(got[1], null);
  const both = pair(hex((big(a.key) + big(b.key)) % N)).pub;
  assert.equal(got[2], both);
  assert.equal(got[3], both);
});

test('its signatures pass OpenSSL, and it checks OpenSSL\'s', async () => {
  const signer = pair();
  const message = crypto.randomBytes(100);
  const digest = crypto.createHash('sha256').update(message).digest('hex');
  const theirs = pair();
  const signed = (text, who = theirs) =>
    crypto
      .sign('sha256', text, {
        key: crypto.createPrivateKey({ key: jwk(who.pub, who.key), format: 'jwk' }),
        dsaEncoding: 'ieee-p1363',
      })
      .toString('hex');
  const good = signed(message);
  const r = good.slice(0, 64);
  const s = good.slice(64);
  const verify = (over) => ({ op: 'verify', theirs: theirs.pub, digest, r, s, ...over });
  // A digest of all ones is above the curve's order, so it has to be reduced first.
  const high = 'ff'.repeat(32);
  const got = await answers([
    { op: 'sign', key: signer.key, digest, k: pair().key },
    { op: 'sign', key: signer.key, digest: high, k: hex(N - 2n) },
    verify({}),
    verify({ digest: crypto.createHash('sha256').update('other').digest('hex') }),
    verify({ r: hex(big(r) ^ 2n) }),
    verify({ s: hex(big(s) ^ (1n << 100n)) }),
    verify({ theirs: signer.pub }),
    verify({ r: hex(0n) }),
    verify({ s: hex(0n) }),
    verify({ r: hex(N) }),
    verify({ s: hex(big(s) + N > 1n << 256n ? N : big(s) + N).slice(-64) }),
    verify({ theirs: theirs.pub.slice(0, 64) + hex(big(theirs.pub.slice(64)) ^ 1n) }),
    verify({ r: r.slice(2) }),
  ]);
  const key = crypto.createPublicKey({ key: jwk(signer.pub), format: 'jwk' });
  const passes = (signature, text) =>
    crypto.verify(
      'sha256',
      text,
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature.r + signature.s, 'hex'),
    );
  assert.ok(passes(got[0], message), 'OpenSSL takes its signature');
  // Nothing hashes to all ones, so that signature is checked by the arithmetic it stands for.
  const k = N - 2n;
  const inverse = (n) => {
    let [a, b, x, y] = [n % N, N, 1n, 0n];
    while (b) [a, b, x, y] = [b, a % b, y, x - (a / b) * y];
    return ((x % N) + N) % N;
  };
  assert.equal(got[1].r, hex(big(pair(hex(k)).pub.slice(0, 64)) % N));
  assert.equal(
    got[1].s,
    hex((inverse(k) * ((big(high) % N) + big(got[1].r) * big(signer.key))) % N),
  );
  assert.deepEqual(got.slice(2), [true, ...Array(10).fill(false)]);
});
