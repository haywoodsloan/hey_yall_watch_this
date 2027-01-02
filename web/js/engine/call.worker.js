// Seals and opens a voice on the browser's own call audio (call.js): every Opus packet an RTP
// sender of this page encodes is sealed with the talker's share key before it leaves, and every
// one a receiver gets is opened with the keys of the voice it comes from, as the stream's own
// messages are (seal.js). A packet that cannot be sealed is never sent in the clear; one that
// cannot be opened is dropped, and the browser's jitter buffer covers the gap as a lost packet.
// The page hears how many each voice opened and could not open, at most every COUNT_MS.

import {LINGER_MS, keyTurn, sealKit} from './seal.js';

const kits = new Map(), turns = new Map(), counts = new Map();
// Additional data: the relay wire's version and CALL, so a body from the stream cannot be
// passed off as a call packet, or the other way round.
const AAD = new Uint8Array([2, 17]);
const COUNT_MS = 200;
// A voice this page sends and one it hears never share a tag.
const kitOf = (tag, sending) => {
	if (!kits.has(tag)) kits.set(tag, sealKit(sending ? 0 : LINGER_MS));
	return kits.get(tag);
};
// Which key this page's own voice is sealed with. A new one waits, as a screen's does: sealed with
// it at once, the voice would be lost to everyone it had not reached yet.
const turnOf = (tag) => {
	if (!turns.has(tag)) turns.set(tag, keyTurn(kitOf(tag, true)));
	return turns.get(tag);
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
	// Only a voice this page sends comes with the key to seal it with (call.js's `callKeys`).
	if (data.current !== undefined) {
		turnOf(data.tag).take(data.list, data.current, data.fresh, data.cut);
	} else {
		kitOf(data.tag, false).set(data.list, data.cut);
	}
};

self.onrtctransform = (event) => {
	const transformer = event.transformer, options = transformer.options || {};
	const tag = String(options.tag || ''), sending = options.side === 'send';
	const kit = kitOf(tag, sending);
	const transform = sending
		? async (frame, out) => {
			const body = await kit.seal(turnOf(tag).using, AAD, new Uint8Array(frame.data));
			if (!body) return;
			frame.data = body.buffer;
			out.enqueue(frame);
		}
		: async (frame, out) => {
			const bytes = new Uint8Array(frame.data);
			// Padding the browser sends to measure the way (its first packets are): no sound in it.
			if (!bytes.length) return;
			const plain = bytes.length > 32 ? await kit.open(bytes, AAD) : null;
			tally(tag, !!plain);
			if (!plain) return;
			frame.data = plain.buffer;
			out.enqueue(frame);
		};
	transformer.readable.pipeThrough(new TransformStream({transform}))
		.pipeTo(transformer.writable).catch(() => { /* the connection closed */ });
};
