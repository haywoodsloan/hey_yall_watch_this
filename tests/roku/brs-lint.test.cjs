// Mistakes BrightScript makes easy and says nothing about until the line runs, looked for in
// the app's source (tv/roku/app) and the tests' scripts (tests/roku/brs). Names have no case
// in BrightScript, which is behind the first two. The last test runs the syntax checker
// (BrighterScript's `bsc`, with tv/roku/bsconfig.json) over the app as a Roku would load it.
// Run with `node --test tests/roku/brs-lint.test.cjs`.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'tv', 'roku', 'app');
const FOLDERS = [
  path.join(APP, 'lib'),
  path.join(APP, 'components'),
  path.join(APP, 'source'),
  path.join(__dirname, 'brs'),
];

// Every script, as lines without their strings' contents and comments.
const scripts = () =>
  FOLDERS.flatMap((folder) =>
    fs
      .readdirSync(folder)
      .filter((file) => file.endsWith('.brs'))
      .map((file) => ({
        file,
        lines: fs
          .readFileSync(path.join(folder, file), 'utf8')
          .split('\n')
          .map((line) => line.replace(/"[^"]*"/g, '""').replace(/'.*$/, '')),
      })),
  );

// A variable named as a function hides it: `bytes = Bytes("00")` works once, and after it
// `Bytes(...)` calls the variable.
const hidden = ({ file, lines }) => {
  const found = [];
  let locals = null;
  let calls = [];
  lines.forEach((line, index) => {
    const head = /^\s*(?:function|sub)\s+\w+\s*\((.*)\)/i.exec(line);
    if (head) {
      locals = new Set();
      calls = [];
      for (const part of head[1].split(',')) {
        const name = /^\s*(\w+)/.exec(part);
        if (name) locals.add(name[1].toLowerCase());
      }
      return;
    }
    if (!locals) return;
    if (/^\s*end\s+(function|sub)\b/i.test(line)) {
      for (const [name, at] of calls) {
        if (locals.has(name.toLowerCase())) found.push(`${file}:${at} calls the variable ${name}`);
      }
      locals = null;
      return;
    }
    const set =
      /^\s*(\w+)[%&#!$]?\s*=[^=]/.exec(line) ||
      /^\s*for\s+(?:each\s+)?(\w+)/i.exec(line) ||
      /^\s*catch\s+(\w+)/i.exec(line);
    if (set) locals.add(set[1].toLowerCase());
    for (const call of line.matchAll(/(^|[^.\w])(\w+)\(/g)) calls.push([call[2], index + 1]);
  });
  return found;
};

// Two names in one object that differ only in case are one name: the second replaces the
// first, so `sack: invalid` would take the place of `Sack: SctpSack`.
const twice = ({ file, lines }) => {
  const found = [];
  const open = [];
  lines.forEach((line, index) => {
    if (/\{\s*$/.test(line)) return void open.push(new Map());
    if (/^\s*\}/.test(line)) return void open.pop();
    const name = /^\s*(\w+)\s*:/.exec(line);
    if (!name || !open.length) return;
    const names = open[open.length - 1];
    const key = name[1].toLowerCase();
    if (names.has(key)) found.push(`${file}:${index + 1} ${name[1]} is also line ${names.get(key)}`);
    names.set(key, index + 1);
  });
  return found;
};

// A whole number of ten digits or more is a floating-point number unless it ends in `&`,
// and a floating-point number loses its last digits.
const long = ({ file, lines }) =>
  lines.flatMap((line, index) =>
    /(^|[^\w.&])\d{10,}(?![\d&])/.test(line) ? [`${file}:${index + 1} ${line.trim()}`] : [],
  );

test('no variable hides a function it calls', () => {
  assert.deepEqual(scripts().flatMap(hidden), []);
  const made = { file: 'x.brs', lines: ['sub A(bytes as object)', '  b = Bytes("")', 'end sub'] };
  assert.equal(hidden(made).length, 1, 'the check sees one it is shown');
});

test('no object names one thing twice', () => {
  assert.deepEqual(scripts().flatMap(twice), []);
  const made = { file: 'x.brs', lines: ['x = {', '  sack: 1', '  Sack: 2', '}'] };
  assert.equal(twice(made).length, 1, 'the check sees one it is shown');
});

test('no whole number is long enough to turn into a floating-point one', () => {
  assert.deepEqual(scripts().flatMap(long), []);
  assert.equal(long({ file: 'x.brs', lines: ['x = 2130706431 - n'] }).length, 1);
  assert.equal(long({ file: 'x.brs', lines: ['x = 4294967296& - n'] }).length, 0);
});

// The checker reads each component with the scripts its XML lists, so it also finds a
// function a component calls and never loads. Its own warning about a variable named as a
// function is left out (bsconfig.json): it counts every such name, and the first test here
// counts the ones that do harm.
test('the syntax checker finds nothing in the app', () => {
  const checker = path.join(ROOT, 'tv', 'roku', 'node_modules', '.bin', 'bsc');
  assert.ok(fs.existsSync(checker), 'No syntax checker: run `npm ci --prefix tv/roku`.');
  const done = spawnSync(checker, ['--project', 'bsconfig.json'], {
    cwd: path.join(ROOT, 'tv', 'roku'),
    encoding: 'utf8',
  });
  const said = `${done.stdout}${done.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
  assert.equal(done.status, 0, said);
  assert.doesNotMatch(said, /error BS\d+/);
});
