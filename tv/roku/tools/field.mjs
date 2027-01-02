// Writes tv/roku/app/lib/field.brs: the multiplications, additions, and subtractions of
// P-256's two fields, with every loop written out. BrightScript is interpreted, and a loop
// over an array costs several times the arithmetic inside it.
//
//   node tv/roku/tools/field.mjs          write the file
//   node tv/roku/tools/field.mjs --check  fail if the file is not what this would write
//
// A number is ten 28-bit limbs, least first, in 64-bit integers (p256.brs). A field's numbers
// are in Montgomery form, times 2^280. Ten limbs hold 280 bits and a modulus has 256, so
// nothing here reduces its answer all the way: a product is below 1.01 times the modulus for
// any two numbers below 2^262, a sum is just the sum, and a difference adds a multiple of
// the modulus that is larger than what it takes away. p256.brs says how large each number
// can get.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BITS = 28n;
export const LIMBS = 10;
export const BASE = 1n << BITS;
export const R = 1n << (BITS * BigInt(LIMBS));
export const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
export const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const WIDE = 4;
const OUT = fileURLToPath(new URL('../app/lib/field.brs', import.meta.url));

const limbs = (n) =>
  Array.from({ length: LIMBS }, (_, i) => (n >> (BITS * BigInt(i))) & (BASE - 1n));
const lit = (n) => `${n}&`;
const list = (n) => `[${limbs(n).map(lit).join(', ')}]`;

// -1/n modulo one limb.
function negInverse(n) {
  let x = 1n;
  for (let i = 0; i < 6; i++) x = (x * (2n - ((n * x) % BASE) + BASE)) % BASE;
  return (BASE - x) % BASE;
}

// Long sums break onto lines of four terms, each line one statement, so no line of the file
// is long and no statement adds up more than four products before the running total.
function sum(lines, terms) {
  for (let i = 0; i < terms.length; i += WIDE) {
    lines.push(`    s& = s& + ${terms.slice(i, i + WIDE).join(' + ')}`);
  }
}

// a times b (or a squared) divided by 2^280, modulo n. The product and the multiple of n
// that clears its low half go column by column, so each column is divided once.
function product(name, n, square) {
  const mod = limbs(n);
  const k = negInverse(n);
  const lines = [`function ${name}(a as object${square ? '' : ', b as object'}) as object`];
  for (let i = 0; i < LIMBS; i++) lines.push(`    a${i}& = a[${i}]`);
  if (!square) for (let i = 0; i < LIMBS; i++) lines.push(`    b${i}& = b[${i}]`);
  lines.push('    s& = 0&');
  for (let col = 0; col < 2 * LIMBS - 1; col++) {
    const low = col < LIMBS;
    const terms = [];
    const twice = [];
    for (let i = Math.max(0, col - LIMBS + 1); i <= Math.min(LIMBS - 1, col); i++) {
      const j = col - i;
      if (!square) terms.push(`a${i}& * b${j}&`);
      else if (i === j) terms.push(`a${i}& * a${i}&`);
      else if (i < j) twice.push(`a${i}& * a${j}&`);
    }
    for (let i = 0; i < twice.length; i += 3) {
      terms.push(`2& * (${twice.slice(i, i + 3).join(' + ')})`);
    }
    // The multiple of n: its limb for this column is only known once the column is summed.
    for (let i = Math.max(0, col - LIMBS + 1); i <= Math.min(LIMBS - 1, low ? col - 1 : col); i++) {
      const limb = mod[col - i];
      if (limb === 1n) terms.push(`q${i}&`);
      else if (limb !== 0n) terms.push(`q${i}& * ${lit(limb)}`);
    }
    sum(lines, terms);
    if (low) {
      const q = `s& mod ${lit(BASE)}`;
      lines.push(`    q${col}& = ${k === 1n ? q : `((${q}) * ${lit(k)}) mod ${lit(BASE)}`}`);
      lines.push(`    s& = (s& + q${col}& * ${lit(mod[0])}) \\ ${lit(BASE)}`);
    } else {
      lines.push(`    o${col - LIMBS}& = s& mod ${lit(BASE)}`);
      lines.push(`    s& = s& \\ ${lit(BASE)}`);
    }
  }
  const out = Array.from({ length: LIMBS - 1 }, (_, i) => `o${i}&`);
  lines.push(`    return [${out.join(', ')}, s&]`, 'end function');
  return lines.join('\n');
}

// a + b, or a - b plus `times` the modulus. The modulus's multiple is spread so that each of
// its limbs but the top is at least a full limb, and no column goes below zero.
function linear(name, n, times) {
  const lines = [`function ${name}(a as object, b as object) as object`];
  const spread = times ? limbs(n * BigInt(times)) : [];
  if (times) {
    spread[LIMBS - 1] = (n * BigInt(times)) >> (BITS * BigInt(LIMBS - 1));
    for (let i = 0; i < LIMBS - 1; i++) {
      spread[i] += BASE;
      spread[i + 1] -= 1n;
    }
  }
  for (let i = 0; i < LIMBS; i++) {
    const term = times ? `a[${i}] + ${lit(spread[i])} - b[${i}]` : `a[${i}] + b[${i}]`;
    lines.push(i ? `    s& = (s& \\ ${lit(BASE)}) + ${term}` : `    s& = ${term}`);
    if (i < LIMBS - 1) lines.push(`    o${i}& = s& mod ${lit(BASE)}`);
  }
  const out = Array.from({ length: LIMBS - 1 }, (_, i) => `o${i}&`);
  lines.push(`    return [${out.join(', ')}, s&]`, 'end function');
  return lines.join('\n');
}

// A field's constants: its modulus, 1 and 2^280 in Montgomery form, and its own functions.
function field(name, prefix, n) {
  return [
    `function ${name}() as object`,
    '    f = {}',
    `    f.n = ${list(n)}`,
    `    f.one = ${list(R % n)}`,
    `    f.r2 = ${list((R * R) % n)}`,
    `    f.plain = ${list(1n)}`,
    `    f.mul = ${prefix}Mul`,
    `    f.sqr = ${prefix}Sqr`,
    '    return f',
    'end function',
  ].join('\n');
}

export function source() {
  return [
    "' Written by tv/roku/tools/field.mjs, which explains it. Change that, not this.",
    field('FieldP', 'Fp', P),
    field('FieldOrder', 'Fn', ORDER),
    product('FpMul', P, false),
    product('FpSqr', P, true),
    linear('FpAdd', P, 0),
    linear('FpSub2', P, 2),
    linear('FpSub16', P, 16),
    linear('FpSub32', P, 32),
    product('FnMul', ORDER, false),
    product('FnSqr', ORDER, true),
    '',
  ].join('\n\n').replace(/\n\n$/, '\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    if (readFileSync(OUT, 'utf8') !== source()) {
      console.error('tv/roku/app/lib/field.brs is stale: run node tv/roku/tools/field.mjs');
      process.exit(1);
    }
  } else {
    writeFileSync(OUT, source());
  }
}
