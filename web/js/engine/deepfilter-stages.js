// Which of DeepFilterNet's two stages run on a frame. The library guesses how far each frame is
// over the noise (its local SNR, -15 to 35 dB) and skips stages by three limits: under the first
// the frame is muted outright, over the second it is left as it came, and over the third the
// deep filter is skipped and only the first stage's gains are used.
//
// Those gains are not made to stand alone: they take about 12 dB out of a clear voice, which the
// deep filter would have put right. With the library's own limits (`OWN`) that was a quarter to
// a half of what a person said in a quiet room, words' first sounds included (measured
// 2026-12-31). The project's command line and its C library both set `OPEN` instead, the ends
// of the scale, so both stages always run. Its WebAssembly build has no call for that, so they
// are written where the running program keeps them.

const OWN = [-10, 30, 20], OPEN = [-15, 35, 35];
// How far into the filter's state (4-byte words) they are looked for: they are at word 246 in
// the build we ship.
const WORDS = 1024;

// Sets the limits of the filter at `state` (`df_create`'s answer) in the program's `memory`.
// Throws where they are not there: another build, whose limits have to be looked at again.
export const openStages = (memory, state) => {
	const held = new Float32Array(memory.buffer, state, WORDS);
	const at = held.findIndex((_, word) => OWN.every((limit, k) => held[word + k] === limit));
	if (at < 0) throw new Error('unexpected program');
	held.set(OPEN, at);
};
