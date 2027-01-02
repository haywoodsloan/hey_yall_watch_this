// Runs the Roku app whole, as the package a Roku would install, in the simulator (brs-node):
// its screen, its network thread, and a remote whose keys are pressed over the simulator's
// external control port, as a Roku's phone app presses them.
//
// The app prints a line for its developer whenever what it shows changes ("[hywt] ..."),
// and the tests read those. The simulator draws the screens but plays no video: where a
// player would read the stream, a test reads it with ffmpeg.
//
// The simulator's control port is always 8060, so one app runs at a time.

const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROKU = path.join(__dirname, '..', '..', 'tv', 'roku');
const CLI = path.join(ROKU, 'node_modules', 'brs-node', 'bin', 'brs.cli.js');
const CONTROL = 'http://127.0.0.1:8060';
// What a room's code may hold, in the order the app's grid shows it, eight to a row.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let packed;
// The app as a package, packed once.
const pack = () => {
	packed ||= (async () => {
		const tools = await import(path.join(ROKU, 'tools', 'package.mjs'));
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hywt-roku-app-')), 'hywt.zip');
		fs.writeFileSync(file, tools.pack());
		return file;
	})();
	return packed;
};

// Starts the app, pointed at the copy of the site at `site`. Gives:
//   lines            what the app printed for its developer, without the "[hywt] "
//   heard(pattern)   the match of the first line after the last one given that fits
//   quiet(pattern, ms)   true if no such line comes in `ms`
//   key(name)        presses a key of the remote: Up, Down, Left, Right, Select, Back, Play,
//                    or Lit_x for a letter typed on a phone
//   code(text)       types a room's code on the app's grid, with the arrows and OK, and
//                    leaves the focus on Join
//   close()
const launch = async ({site}) => {
	if (!fs.existsSync(CLI)) throw new Error('No simulator: run `npm ci --prefix tv/roku`.');
	const child = spawn(process.execPath, [CLI, '--ecp', '-k', `site=${site.replace(/\/$/, '')}`,
		await pack()], {stdio: ['ignore', 'pipe', 'pipe']});
	const app = {lines: [], log: [], given: 0, at: [0, 0]};
	let rest = '', wake = null, ended = false;
	const read = (chunk) => {
		const lines = (rest + chunk).split('\n');
		rest = lines.pop();
		for (const line of lines) {
			if (line.startsWith('[hywt] ')) app.lines.push(line.slice(7).trim());
			else if (line.trim()) app.log.push(line);
		}
		if (wake) wake();
	};
	child.stdout.setEncoding('utf8').on('data', read);
	child.stderr.setEncoding('utf8').on('data', read);
	const gone = new Promise((resolve) => child.on('close', () => {
		ended = true;
		if (wake) wake();
		resolve();
	}));

	app.heard = async (pattern, ms = 20000) => {
		const until = Date.now() + ms;
		for (;;) {
			while (app.given < app.lines.length) {
				const found = pattern.exec(app.lines[app.given++]);
				if (found) return found;
			}
			const left = until - Date.now();
			if (ended || left <= 0) {
				throw new Error(`The app never said ${pattern}${ended ? ' and is gone' : ''}. It said:\n`
					+ `${app.lines.slice(-12).join('\n')}\n${app.log.slice(-6).join('\n')}`);
			}
			await new Promise((resolve) => {
				const timer = setTimeout(resolve, left);
				wake = () => {
					clearTimeout(timer);
					resolve();
				};
			});
			wake = null;
		}
	};
	app.quiet = async (pattern, ms) => {
		const from = app.lines.length;
		await sleep(ms);
		return !app.lines.slice(from).some((line) => pattern.test(line));
	};
	// The simulator's own "keypress" lets the key go 300 ms later, and a key pressed again
	// before that is not pressed at all. So a press here is a key down and a key up.
	app.key = async (name) => {
		for (const move of ['keydown', 'keyup']) {
			const answer = await fetch(`${CONTROL}/${move}/${name}`, {method: 'POST'});
			if (!answer.ok) throw new Error(`The remote's ${name} was not taken (${answer.status}).`);
			await sleep(50);
		}
	};
	app.code = async (text) => {
		for (const char of text) {
			const index = ALPHABET.indexOf(char), row = index >> 3, column = index & 7;
			if (index < 0) throw new Error(`${char} is not on the grid.`);
			for (; app.at[0] > row; app.at[0]--) await app.key('Up');
			for (; app.at[0] < row; app.at[0]++) await app.key('Down');
			for (; app.at[1] > column; app.at[1]--) await app.key('Left');
			for (; app.at[1] < column; app.at[1]++) await app.key('Right');
			await app.key('Select');
		}
		for (; app.at[0] < 4; app.at[0]++) await app.key('Down');
		// Under the last two columns is another button.
		await app.key('Left');
	};
	app.close = async () => {
		child.kill('SIGKILL');
		await gone;
	};

	try {
		// Its network thread is up once it tells the screen so, and the remote once the
		// control port answers.
		await app.heard(/^told view=idle/, 30000);
		for (let tries = 0; ; tries++) {
			const up = await fetch(`${CONTROL}/query/device-info`).then((answer) => answer.ok, () => false);
			if (up) break;
			if (tries > 50) throw new Error('The simulator\'s remote never answered.');
			await sleep(100);
		}
	} catch (error) {
		await app.close();
		throw error;
	}
	return app;
};

module.exports = {launch, pack};
