// Runs the Roku app's BrightScript without a Roku, in brs-node: a simulator of a Roku that has
// real sockets and real AES, HMAC, and SHA-256 behind the same components. It is not a Roku.
// How fast the code runs, and everything about the player, only a device can say.
//
// A test's script is tests/roku/brs/<name>.brs. It is started as the app's `main`, with the
// app's own library (tv/roku/app/lib) beside it, reads what the test hands it from
// pkg:/input.json, and answers with lines that begin "=> " and hold JSON.
//
// The simulator is a package of tv/roku's own: `npm ci --prefix tv/roku`.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const LIB = path.join(ROOT, 'tv', 'roku', 'app', 'lib');
// HYWT_BRS names another simulator to run in its place, such as a copy that counts the work a
// program does (tv/roku/README.md, "How fast a Roku has to be").
const CLI = process.env.HYWT_BRS
	|| path.join(ROOT, 'tv', 'roku', 'node_modules', 'brs-node', 'bin', 'brs.cli.js');

// What the simulator says of the machine it runs on, which is nothing about the script.
const NOISE = /^Unable to get the Network Gateway|^spawnSync ip ENOENT/;

// Starts a script. `answers` fills as it prints them, `next()` waits for the one after the
// last it gave out, `done` settles when the script ends (and fails if it crashed), and
// `stop()` ends it. `within` is a command to run the simulator through, which is how a test
// puts a Roku in a home of its own (tests/roku/net/homes.cjs).
function start(name, input = {}, within = []) {
	if (!fs.existsSync(CLI)) throw new Error('No simulator: run `npm ci --prefix tv/roku`.');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-roku-'));
	fs.cpSync(LIB, path.join(root, 'lib'), { recursive: true });
	fs.copyFileSync(path.join(__dirname, 'brs', `${name}.brs`), path.join(root, 'main.brs'));
	fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify(input));
	const files = fs
		.readdirSync(LIB)
		.filter((file) => file.endsWith('.brs'))
		.map((file) => `lib/${file}`);
	const words = [...within, process.execPath, CLI, '-r', root, 'main.brs', ...files];
	const child = spawn(words[0], words.slice(1), {
		cwd: root,
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	const run = { answers: [], log: [], given: 0, waiting: null, ended: false };
	const wake = () => {
		const waiting = run.waiting;
		run.waiting = null;
		if (waiting) waiting();
	};
	let rest = '';
	const read = (chunk) => {
		const lines = (rest + chunk).split('\n');
		rest = lines.pop();
		for (const line of lines) {
			if (line.startsWith('=> ')) run.answers.push(JSON.parse(line.slice(3)));
			else if (line.trim() && !NOISE.test(line)) run.log.push(line);
		}
		wake();
	};
	child.stdout.setEncoding('utf8').on('data', read);
	child.stderr.setEncoding('utf8').on('data', read);

	run.done = new Promise((resolve, reject) => {
		child.on('error', reject);
		child.on('close', (code) => {
			run.ended = true;
			fs.rmSync(root, { recursive: true, force: true });
			wake();
			const crashed = run.log.some((line) => line.includes('EXIT_BRIGHTSCRIPT_CRASH'));
			if (run.stopped || (code === 0 && !crashed)) resolve(run.answers);
			else reject(new Error(`${name}.brs failed (${code}):\n${run.log.join('\n')}`));
		});
	});
	// A failure is told to whoever waits on `done` or `next`, and is not an unhandled one.
	run.done.catch(() => {});

	run.next = async (ms = 30000) => {
		const until = Date.now() + ms;
		while (run.answers.length <= run.given) {
			if (run.ended) {
				await run.done;
				throw new Error(`${name}.brs ended with no further answer:\n${run.log.join('\n')}`);
			}
			const left = until - Date.now();
			if (left <= 0) throw new Error(`${name}.brs gave no answer in ${ms} ms:\n${run.log.join('\n')}`);
			await new Promise((resolve) => {
				const timer = setTimeout(resolve, left);
				run.waiting = () => {
					clearTimeout(timer);
					resolve();
				};
			});
		}
		return run.answers[run.given++];
	};
	run.stop = async () => {
		run.stopped = true;
		if (!run.ended) child.kill('SIGKILL');
		await run.done;
	};
	return run;
}

// Runs a script to its end and gives its answers.
function run(name, input) {
	return start(name, input).done;
}

module.exports = { start, run };
