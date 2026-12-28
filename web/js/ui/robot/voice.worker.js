// Makes the robot voice's sound off the page, which making it would hold up. Asked with
// {id, text, pitch, rate}; answers {id, samples, rate}, with no samples where it could not.

import {startFlite} from './flite.js';

const PROGRAM = new URL('../../../vendor/flite/flite.wasm.gz.bin', import.meta.url);

// The program, unpacked here unless the host sent it so that the browser already had.
const download = async () => {
	const answer = await fetch(PROGRAM);
	if (!answer.ok) throw new Error('no voice');
	const bytes = new Uint8Array(await answer.arrayBuffer());
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return WebAssembly.compile(bytes);
	return WebAssembly.compile(await new Response(new Blob([bytes]).stream()
		.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
};

// Each is tried again by the next asking where it failed.
let program = null, engine = null;
const ready = () => {
	program = program || download();
	engine = engine || program.then(startFlite);
	return engine;
};

let last = Promise.resolve();
self.onmessage = ({data: {id, text, pitch, rate}}) => {
	last = last.then(async () => {
		try {
			const said = (await ready()).say(text, {pitch, rate});
			self.postMessage({id, ...said}, [said.samples.buffer]);
		} catch (e) {
			engine = null;
			await Promise.resolve(program).catch(() => { program = null; });
			self.postMessage({id, samples: null, rate: 0});
		}
	});
};
