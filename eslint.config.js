// Lint for the site's plain ES modules and their tests. Run with `npm run lint`.
const browser = Object.fromEntries([
	'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
	'performance',
	'crypto', 'console', 'fetch', 'URL', 'URLSearchParams', 'Blob', 'TextEncoder', 'TextDecoder',
	'WebSocket', 'Worker', 'MessageChannel', 'RTCPeerConnection', 'AudioContext',
	'OfflineAudioContext',
	'AudioWorklet', 'DOMException',
	'AudioWorkletNode', 'HTMLMediaElement', 'MediaStream', 'MediaStreamTrackProcessor', 'VideoEncoder',
	'VideoDecoder', 'AudioEncoder', 'AudioDecoder', 'EncodedVideoChunk', 'EncodedAudioChunk',
	'VideoFrame', 'AudioData', 'createImageBitmap', 'requestAnimationFrame',
	'cancelAnimationFrame', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
	'queueMicrotask', 'atob', 'btoa', 'globalThis', 'ResizeObserver', 'HTMLElement', 'Event',
	'CustomEvent', 'EventTarget', 'AbortController', 'structuredClone', 'getComputedStyle',
	'matchMedia', 'WebAssembly', 'caches', 'Response', 'DecompressionStream', 'Audio',
	'RTCRtpSender', 'RTCRtpScriptTransform', 'TransformStream', 'WritableStream',
].map((name) => [name, 'readonly']));
const worker = {postMessage: 'readonly', close: 'readonly', onmessage: 'writable', self: 'readonly'};
const worklet = {
	AudioWorkletProcessor: 'readonly', registerProcessor: 'readonly', currentFrame: 'readonly',
	sampleRate: 'readonly', WebAssembly: 'readonly',
};
const rules = {
	'no-undef': 'error',
	'no-unused-vars': ['error', {args: 'none', caughtErrors: 'none'}],
	'no-import-assign': 'error',
	'no-const-assign': 'error',
	'no-dupe-keys': 'error',
	'no-unreachable': 'error',
	'no-redeclare': 'error',
	'prefer-const': 'error',
	eqeqeq: ['error', 'always'],
};

export default [
	// Vendored code is kept exactly as it was made (web/vendor/*/README.md).
	{ignores: ['node_modules/**', '**/.venv/**', 'web/vendor/**']},
	{
		files: ['web/**/*.js', 'tests/**/*.mjs', 'tests/**/*.js'],
		languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: browser},
		rules,
	},
	{
		// Loaded in the head as a classic, blocking script, before any module.
		files: ['web/js/theme.js'],
		languageOptions: {sourceType: 'script'},
	},
	{
		files: ['web/**/*.worker.js'],
		languageOptions: {globals: {...browser, ...worker}},
	},
	{
		files: ['web/**/*.worklet.js', 'tools/**/*.worklet.js'],
		languageOptions: {globals: worklet},
	},
	{
		files: ['tests/**/*.mjs'],
		languageOptions: {globals: {process: 'readonly', Buffer: 'readonly',
			ReadableStream: 'readonly'}},
	},
	{
		// The cough detector's data and evaluation scripts, run in Node.
		files: ['tools/**/*.mjs'],
		languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: {...browser,
			process: 'readonly', Buffer: 'readonly'}},
		rules,
	},
	{
		// The stand-in for the Roku app's network code, which runs in Node.
		files: ['tv/roku/ref/**/*.mjs'],
		languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: {Buffer: 'readonly',
			performance: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
			setTimeout: 'readonly', WebSocket: 'readonly'}},
		rules,
	},
	{
		// What writes parts of the Roku app, run by hand in Node.
		files: ['tv/roku/tools/**/*.mjs'],
		languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: {process: 'readonly',
			console: 'readonly', URL: 'readonly'}},
		rules,
	},
	{
		// The browser tests: CommonJS in Node, with functions that run inside the page.
		files: ['tests/**/*.cjs'],
		languageOptions: {ecmaVersion: 2023, sourceType: 'commonjs', globals: {...browser,
			require: 'readonly', module: 'writable', __dirname: 'readonly', process: 'readonly',
			Buffer: 'readonly'}},
		rules,
	},
];
