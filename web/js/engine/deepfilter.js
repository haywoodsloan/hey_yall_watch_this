// Advanced noise suppression for a microphone: DeepFilterNet 3 (web/vendor/deepfilternet), a
// deep network that takes out loud noise, like a television, a crowd or traffic, that RNNoise
// lets through, at some cost to the voice and more of the computer's time.
//
// Its two files, about 19 MB, are downloaded the first time someone chooses it, and kept in
// the browser's Cache Storage, so every later room and visit reads them from there. Nothing is
// downloaded for anyone who never chooses it.
//
// The network runs in a worker (deepfilter.worker.js), and the audio thread only carries the
// sound to it and back (deepfilter.worklet.js).

const WORKLET = new URL('./deepfilter.worklet.js', import.meta.url);
const WORKER = new URL('./deepfilter.worker.js', import.meta.url);
// The files, their sizes and their SHA-256 (web/vendor/deepfilternet/README.md;
// tests/web/unit/deepfilter.test.mjs checks them against the files).
export const FILES = {
	wasm: {
		url: new URL('../../vendor/deepfilternet/df_bg.wasm', import.meta.url),
		bytes: 10808003,
		sha256: 'a1ff0441a02d7aa578a385f0140bfbb01dfa3e6d957c4267802faeddd862771f',
		type: 'application/wasm',
	},
	model: {
		url: new URL('../../vendor/deepfilternet/DeepFilterNet3_onnx.bin', import.meta.url),
		bytes: 7983136,
		sha256: 'c94d91f70911001c946e0fabb4aa9adc37045f45a03b56008cb0c8244cb63616',
		type: 'application/octet-stream',
	},
};
export const DOWNLOAD_BYTES = FILES.wasm.bytes + FILES.model.bytes;
// The browser's store for them, named after this build, so a new build is downloaded once
// and the old one let go.
const STORE_PREFIX = 'hywt-deepfilternet-';
export const STORE = STORE_PREFIX + FILES.wasm.sha256.slice(0, 12) + FILES.model.sha256.slice(0, 12);
// How long the worker may take to build the network.
const START_MS = 20000;

// Where loading is, for the page to show: idle, loading (with how far), ready or failed.
const status = {state: 'idle', loaded: 0};
let loading = null, loaded = null;
const worklets = new WeakMap();

export const advancedStatus = () => ({state: status.state,
	fraction: Math.min(1, status.loaded / DOWNLOAD_BYTES)});
export const advancedReady = () => !!loaded;

const hex = (buffer) => [...new Uint8Array(buffer)]
	.map((byte) => byte.toString(16).padStart(2, '0')).join('');

// The store, or null where the browser has none (an insecure page) or refuses it. Stores of
// older builds are let go.
const openStore = async () => {
	if (typeof caches !== 'object') return null;
	try {
		for (const name of await caches.keys()) {
			if (name.startsWith(STORE_PREFIX) && name !== STORE) caches.delete(name).catch(() => {});
		}
		return await caches.open(STORE);
	} catch (e) {
		return null;
	}
};

// Whether both files are already kept here, so choosing Advanced downloads nothing.
export const advancedStored = async () => {
	if (loaded) return true;
	const store = await openStore();
	if (!store) return false;
	try {
		const kept = await Promise.all(Object.values(FILES).map((file) => store.match(file.url.href)));
		return kept.every(Boolean);
	} catch (e) {
		return false;
	}
};

// Downloads a file, counting it as it comes.
const download = async (file, signal) => {
	const answer = await fetch(file.url, {signal});
	if (!answer.ok || !answer.body) throw new Error('no suppressor');
	const reader = answer.body.getReader();
	const bytes = new Uint8Array(file.bytes);
	let at = 0;
	for (;;) {
		const {done, value} = await reader.read();
		if (done) break;
		if (at + value.length > bytes.length) throw new Error('no suppressor');
		bytes.set(value, at);
		at += value.length;
		status.loaded += value.length;
	}
	if (at !== bytes.length) throw new Error('no suppressor');
	// A download cut short or changed on the way is not kept.
	if (crypto.subtle && hex(await crypto.subtle.digest('SHA-256', bytes)) !== file.sha256) {
		throw new Error('no suppressor');
	}
	return bytes.buffer;
};

// A file from the store, or downloaded and put there.
const fetchFile = async (store, file, signal) => {
	const url = file.url.href;
	if (store) {
		try {
			const kept = await store.match(url);
			const bytes = kept ? await kept.arrayBuffer() : null;
			if (bytes && bytes.byteLength === file.bytes) {
				status.loaded += file.bytes;
				return bytes;
			}
		} catch (e) { /* read it again from the site */ }
	}
	const bytes = await download(file, signal);
	if (store) {
		await store.put(url, new Response(bytes.slice(0), {headers: {'Content-Type': file.type}}))
			.catch(() => {});
	}
	return bytes;
};

const load = async () => {
	status.state = 'loading';
	status.loaded = 0;
	const store = await openStore();
	// Where one file fails, the other stops too.
	const stop = new AbortController();
	const files = [FILES.wasm, FILES.model].map((file) => fetchFile(store, file, stop.signal)
		.catch((error) => {
			stop.abort();
			throw error;
		}));
	const [wasm, model] = await Promise.all(files);
	let module;
	try {
		module = await WebAssembly.compile(wasm);
	} catch (e) {
		// A kept file that will not compile is thrown away, to be downloaded again next time.
		if (store) await store.delete(FILES.wasm.url.href).catch(() => {});
		throw e;
	}
	return {module, model};
};

// The compiled module and the model, downloaded once and kept; a failure is tried again on
// the next call.
export const loadAdvanced = () => {
	if (!loading) {
		loading = load().then((ready) => {
			loaded = ready;
			status.state = 'ready';
			status.loaded = DOWNLOAD_BYTES;
			return ready;
		}, (error) => {
			loading = null;
			status.state = 'failed';
			throw error;
		});
	}
	return loading;
};

const addWorklet = (ctx) => {
	let ready = worklets.get(ctx);
	if (!ready) {
		ready = ctx.audioWorklet.addModule(WORKLET);
		ready.catch(() => worklets.delete(ctx));
		worklets.set(ctx, ready);
	}
	return ready;
};

// Starts a worker on the network; resolves once it is built.
const startWorker = (module, model, port) => new Promise((resolve, reject) => {
	const worker = new Worker(WORKER, {type: 'module'});
	const fail = () => {
		clearTimeout(timer);
		worker.terminate();
		reject(new Error('no suppressor'));
	};
	const timer = setTimeout(fail, START_MS);
	worker.onmessage = ({data}) => {
		if (data && data.type === 'ready') {
			clearTimeout(timer);
			resolve(worker);
		} else fail();
	};
	worker.onerror = fail;
	worker.postMessage({type: 'start', module, model, port}, [port]);
});

// A node that suppresses the noise in what goes through it with DeepFilterNet, while `on`;
// otherwise it passes the sound through exactly as late. Like engine/denoise.js's: `on(value)`
// switches it and `stop()` frees it, and it calls `onfail` if it breaks while running, and
// `onslow` if this computer cannot keep up with it. Rejects where it cannot run, or before
// its files are loaded (loadAdvanced).
export const deepFilter = async (ctx, on = true) => {
	if (!loaded || typeof Worker !== 'function') throw new Error('no suppressor');
	const {module, model} = loaded;
	await addWorklet(ctx);
	const channel = new MessageChannel();
	const worker = await startWorker(module, model, channel.port2);
	let node;
	try {
		node = new AudioWorkletNode(ctx, 'hywt-deepfilter', {
			numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
			channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
			processorOptions: {on},
		});
	} catch (e) {
		worker.terminate();
		throw new Error('no suppressor');
	}
	node.port.postMessage({type: 'link', port: channel.port1}, [channel.port1]);
	const made = {
		node,
		level: 'advanced',
		onfail: () => {},
		onslow: () => {},
		on(value) { node.port.postMessage({type: 'on', on: !!value}); },
		stop() {
			node.port.postMessage({type: 'stop'});
			try { node.disconnect(); } catch (e) { /* already gone */ }
			worker.terminate();
		},
	};
	worker.onmessage = ({data}) => {
		if (data && data.type === 'slow') made.onslow();
		else if (data && data.type === 'failed') made.onfail();
	};
	worker.onerror = () => made.onfail();
	node.onprocessorerror = () => made.onfail();
	return made;
};
