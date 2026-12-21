// Seals and opens a voice on the browser's own call audio (call.js): every Opus packet an RTP
// sender of this page encodes is sealed with the talker's share key before it leaves, and every
// one a receiver gets is opened with the keys of the voice it comes from, as the stream's own
// messages are (seal.js). A packet that cannot be sealed is never sent in the clear; one that
// cannot be opened is dropped, and the browser's jitter buffer covers the gap as a lost packet.
// The page hears how many each voice opened and could not open, at most every COUNT_MS.

import {sealKit} from './seal.js';

const kits = new Map(), currents = new Map(), counts = new Map();
// Additional data: the relay wire's version and CALL, so a body from the stream cannot be
// passed off as a call packet, or the other way round.
const AAD = new Uint8Array([2, 17]);
const COUNT_MS = 200;
const kitOf = (tag) => {
	if (!kits.has(tag)) kits.set(tag, sealKit());
	return kits.get(tag);
};
const tally = (tag, opened) => {
	const count = counts.get(tag) || {opened: 0, unopened: 0, at: 0};
	counts.set(tag, count);
	if (opened) count.opened++;
	else count.unopened++;
	const now = performance.now();
	if (now - count.at < COUNT_MS) return;
	count.at = now;
	postMessage({type: 'count', tag, opened: count.opened, unopened: count.unopened});
};

self.onmessage = (event) => {
	const data = event.data || {};
	if (data.type !== 'keys' || typeof data.tag !== 'string' || !Array.isArray(data.list)) return;
	kitOf(data.tag).set(data.list);
	currents.set(data.tag, Number(data.current) || 0);
};

self.onrtctransform = (event) => {
	const transformer = event.transformer, options = transformer.options || {};
	const tag = String(options.tag || ''), sending = options.side === 'send', kit = kitOf(tag);
	const transform = sending
		? async (frame, out) => {
			const body = await kit.seal(currents.get(tag) || 0, AAD, new Uint8Array(frame.data));
			if (!body) return;
			frame.data = body.buffer;
			out.enqueue(frame);
		}
		: async (frame, out) => {
			const bytes = new Uint8Array(frame.data);
			const plain = bytes.length > 32 ? await kit.open(bytes, AAD) : null;
			tally(tag, !!plain);
			if (!plain) return;
			frame.data = plain.buffer;
			out.enqueue(frame);
		};
	transformer.readable.pipeThrough(new TransformStream({transform}))
		.pipeTo(transformer.writable).catch(() => { /* the connection closed */ });
};
