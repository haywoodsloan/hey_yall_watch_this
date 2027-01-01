// Settings: this person's name, their microphone and speakers, and how they stream. One
// dialog, opened from the room's top bar and from the lobby's card, in a room or not. What
// it changes applies at once: a switch or a list when it is changed, the name on Enter, on
// leaving its field, and on Done or a close.
//
// A switch is one call to `addSwitch`, at load, with the section it goes at the end of, as
// Bandwidth saver's and Stronger compression's under Streaming are. `get` is read each time the
// dialog opens and after each click; `set` gets the room this page is in, or null in the
// lobby. `note` may be a function, read as often, for words that change, and `warning` is a
// second line, marked as one, shown while it has words. `quieted` says whether Focus
// (focus.js) is overriding the switch, and `describes` names what describes it first.

import {SCREEN_SHARING_ONLY, mayShareScreen} from '../browser.js';
import {STEPS, ceiling} from '../ceiling.js';
import {WHICH, comfort} from '../comfort.js';
import {
	allowDevices, canPickSpeaker, listDevices, onDevicesChanged, setSpeaker, stopSpeakerTest,
	testCeiling, testSpeaker,
} from '../devices.js';
import {canShareMic} from '../capture.js';
import {outputId, rest, steady} from '../engine/audio.js';
import {onChange as onComfort, state as comfortState, unable} from '../engine/comfort.js';
import {engine} from '../engine/index.js';
import {RUNGS} from '../engine/ladder.js';
import {ADVANCED_SAY, advancedStatus, advancedStored} from '../engine/deepfilter.js';
import {GATE_FAILED, onStages, stages as micStages} from '../engine/mic-chain.js';
import {MOTION, focusMode} from '../focus.js';
import {micCleanup} from '../mic-cleanup.js';
import {ERROR_TEXT, cleanName} from '../net/protocol.js';
import {noSignals} from '../pad.js';
import {SelfCheck, opener} from '../self-check.js';
import {settings, strongOn} from '../settings.js';
import {$, el, icon} from './dom.js';
import {captureTrouble} from './room-view.js';
import {SYSTEM_VOICE, Speaker, canSpeak, canUseSystem, voiceChoices} from './speech.js';
import {themePicker} from './theme-picker.js';
import {toast} from './toast.js';

const SYSTEM_DEFAULT = 'System default';
const QUIETING = 'Focus is quieting this.';
const ASKS_STILL = 'Your computer already asks for this.';
const ALL_OFF = 'All Focus switches are off.';
// Focus's switches (focus.js), by the choice each one keeps.
const FOCUS = {
	chimes: 'Join and chat chimes',
	notices: 'Pop-up notices',
	ripples: 'Pointing ripples',
	drawings: 'Drawings on screens',
	reading: 'Reading messages aloud',
	motion: 'Motion',
};
// What the switch does, in Sloan's words (2026-12-20), by the codec this computer's stronger
// compression is in (`engine.encodePlaces`'s `codec`): AV1, or a GPU's HEVC.
const strongLine = (codec) => `Enables ${codec === 'hvc1' ? 'HEVC' : 'AV1'} compression, which `
	+ 'can save about half the bandwidth.';
// Where the GPU has an encoder for it: for most qualities (some on the CPU, which the warning
// names when one is picked), or for all of them.
const GPU_MOST = 'Your GPU supports this encoding for most resolutions and framerates.';
const GPU_ALL = 'Your GPU supports this encoding for all resolutions and framerates.';
// A quality as the toolbar names it, `1440p · 60 fps`.
const rungName = (index) => {
	const [size, rate] = RUNGS[index].id.split('p');
	return `${size}p · ${rate} fps`;
};
// The warning where the GPU has an encoder for it but not at the quality chosen, while
// stronger compression is on.
const strongCpuAt = (index) => `Your processor (CPU) does the encoding at ${rungName(index)}, `
	+ 'the quality you picked. Expect high CPU use, or pick a quality marked GPU.';
// The warning where the GPU has no encoder for it, so the CPU's AV1 does the work.
const STRONG_CPU = 'Your GPU doesn\'t support this encoding, so your CPU will be used instead.';
const NO_STRONG = 'This browser cannot encode AV1 or HEVC.';
const STRONG_NO_SHARE = `Applies to a screen you share. ${SCREEN_SHARING_ONLY}`;
const REPORT_COPIED = 'Connection report copied. Paste it to whoever is looking into a problem.';
const REPORT_SAVED = 'The browser would not copy the report, so it was saved as a file.';
const CEILING_LINES = ['Nothing the site\'s own sound plays is louder than the level you pick.',
	'Doesn\'t cover your computer\'s voices. Use Reading volume.'];
const WHICH_WORDS = {all: 'All sound', voices: 'Friends\' voices', screens: 'Shared audio'};
const COMPUTER_VOICES = 'Your computer\'s voices can\'t be shaped.';
const STRENGTHS = ['Light', 'Medium', 'Strong'];
// Sound comfort's presets: each switch's name, its line, and what its slider is called.
const PRESETS = [
	{name: 'even', label: 'Even out loudness', note: 'Brings loud and quiet closer together.',
		worklet: true},
	{name: 'gentle', label: 'Gentler sound', note: 'Softens sharp, high sounds.'},
	{name: 'clear', label: 'Clearer speech',
		note: 'Brings out the parts of speech that carry words.'},
];
const STRICTNESS = ['Gentle', 'Automatic', 'Strict'];
// Noise cancelling for your own microphone, and what is said under it.
const LEVEL_WORDS = {standard: 'Standard', advanced: 'Advanced', off: 'Off'};
const LEVEL_NOTE = 'Removes background noise like fans and typing from your mic. Turn it off for '
	+ 'music.';
const NEEDS_DOWNLOAD = 'Needs a one-time 10 MB download.';
const WORKS_BEST = 'Works best with noise cancelling on';
const FRIENDS_HEAR = 'Your friends hear you while this records.';
const MIC_PAUSED = 'Your mic is paused while this plays.';
const FELL_BACK = 'Recorded with Standard: Advanced isn\'t downloaded yet.';
const NO_RECORDING = 'The recording could not start.';
const SELF_TITLES = {ready: 'Hear what friends hear', waiting: 'Getting ready',
	recording: 'Recording', recorded: 'After cleanup', playing: 'After cleanup'};
// The main button's words and its accessible name, by the self-check's phase.
const SELF_BUTTONS = {ready: ['Record 5 seconds', 'Record 5 seconds'],
	waiting: ['Stop', 'Stop recording'], recording: ['Stop', 'Stop recording'],
	recorded: ['Play', 'Play recording'], playing: ['Stop', 'Stop playing']};
// What the live region says when the self-check reaches a phase.
const SELF_SAYS = {waiting: 'Getting ready', recording: 'Recording', recorded: 'Recording ready',
	playing: 'Playing'};
// What a switch that cannot work here says, and one that did not start, by what it needs.
const CANNOT_SAY = {worklet: 'This browser can\'t do this.',
	noise: 'This browser can\'t cancel noise here.'};
const FAILED_SAY = {worklet: 'Couldn\'t start.', noise: 'Noise cancelling couldn\'t start.'};
const BLOCKED = 'The microphone is blocked for this site. Allow it in the browser\'s address bar '
	+ 'and try again.';

// Every switch's redraw, and the room the dialog is opened in now (null in the lobby).
const switches = [];
let currentRoom = () => null;

// Adds an on/off switch as the last row of `section`, with `label` for its name and `note`
// (a string, or a function that returns one) for a dimmer line under it. `warning`, the same
// way, is a line under that with a warning sign, shown only while it has words. While
// `quieted()` is true, a line says Focus is quieting it. `describes` are the IDs that lead its
// `aria-describedby`. `get()` says whether it is on; `set(on, room)` turns it on or off, `room`
// being the one this page is in or null. Returns {row, button, refresh}; `refresh()` redraws it
// from `get`.
export const addSwitch = (section,
	{id, label, note, warning, get, set, describes = [], quieted}) => {
	const button = el('button', {type: 'button', id, className: 'switch'});
	button.setAttribute('role', 'switch');
	button.setAttribute('aria-labelledby', `${id}-label`);
	// A label for a button forwards its clicks, so the name works the switch too.
	const text = el('div', {className: 'switch-text'},
		el('label', {id: `${id}-label`, className: 'switch-label', htmlFor: id, text: label}));
	const words = note ? el('span', {id: `${id}-note`, className: 'switch-note'}) : null;
	const caution = warning ? el('span', {className: 'switch-warning', hidden: true},
		icon('warning'), el('span', {id: `${id}-warning`})) : null;
	const quiet = quieted
		? el('span', {id: `${id}-quiet`, className: 'switch-note', text: QUIETING, hidden: true}) : null;
	if (words) text.append(words);
	if (caution) text.append(caution);
	if (quiet) text.append(quiet);
	const refresh = () => {
		const on = String(!!get());
		if (button.getAttribute('aria-checked') !== on) button.setAttribute('aria-checked', on);
		const line = (typeof note === 'function' ? note() : note) || '';
		if (words) {
			if (words.textContent !== line) words.textContent = line;
			if (words.hidden !== !line) words.hidden = !line;
		}
		const alarm = (typeof warning === 'function' ? warning() : warning) || '';
		if (caution) {
			if (caution.lastChild.textContent !== alarm) caution.lastChild.textContent = alarm;
			if (caution.hidden !== !alarm) caution.hidden = !alarm;
		}
		const held = !!quiet && quieted();
		if (quiet && quiet.hidden !== !held) quiet.hidden = !held;
		// A hidden line that is still named would still be read out.
		const described = [...describes, words && line && words.id, caution && alarm && `${id}-warning`,
			held && quiet.id].filter(Boolean).join(' ');
		if (!described) button.removeAttribute('aria-describedby');
		else if (button.getAttribute('aria-describedby') !== described) {
			button.setAttribute('aria-describedby', described);
		}
	};
	button.addEventListener('click', () => {
		const done = set(!get(), currentRoom());
		refresh();
		if (done && typeof done.then === 'function') done.then(refresh, refresh);
	});
	const row = el('div', {className: 'switch-row'}, button, text);
	section.append(row);
	switches.push(refresh);
	refresh();
	return {row, button, refresh};
};

// Fills a device list with System default and `devices`, showing `chosen` where it is listed
// and System default where it is not. Built again only when the devices changed, so a list
// the person has open is not pulled from under them.
const fill = (select, devices, chosen) => {
	const stamp = devices.map((device) => `${device.id}\n${device.label}`).join('\n\n');
	if (select.dataset.stamp !== stamp || !select.options.length) {
		select.dataset.stamp = stamp;
		select.replaceChildren(el('option', {value: '', text: SYSTEM_DEFAULT}),
			...devices.map((device) => el('option', {value: device.id, text: device.label})));
	}
	const value = devices.some((device) => device.id === chosen) ? chosen : '';
	if (select.value !== value) select.value = value;
};

export class SettingsDialog {
	// `room()` is the room this page is in, or null; `renamed(name)` runs when the name is
	// changed here, so the lobby's field shows it.
	constructor({room, renamed}) {
		currentRoom = room;
		this.room = room;
		this.renamed = renamed;
		this.dialog = $('settings-dialog');
		this.name = $('settings-name');
		this.error = $('settings-name-error');
		this.mic = $('settings-mic');
		this.speaker = $('settings-speaker');
		this.opener = null;
		this.unwatch = null;
		this.listing = 0;
		this.found = {mics: [], speakers: [], named: false, withheld: false};
		// The name as last applied, so leaving the field and then Done send it once.
		this.applied = '';
		this.pressedOutside = false;
		// Whether Done or the close button is being pressed (see `bind`).
		this.finishing = false;
		themePicker($('settings-section-appearance'));
		addSwitch($('settings-section-you'), {
			id: 'settings-ask-name',
			label: 'Always ask for my name before joining',
			note: () => this.askNameNote(),
			get: () => settings.get('askName'),
			set: (on) => settings.set('askName', on),
		});
		if (!noSignals()) {
			addSwitch($('settings-section-you'), {
				id: 'settings-status-notes',
				label: 'Post a chat note when I pick a status',
				note: 'Typed commands always post one',
				get: () => settings.get('statusNotes'),
				set: (on) => settings.set('statusNotes', on),
			});
		}
		this.addNoise($('settings-section-sound'));
		addSwitch($('settings-section-sound'), {
			id: 'settings-spread',
			label: 'Spread voices left and right',
			note: 'Needs headphones or stereo speakers',
			get: () => settings.get('spreadVoices'),
			set: (on, current) => (current ? current.setSpreadVoices(on)
				: settings.set('spreadVoices', on)),
		});
		this.addCeiling($('settings-section-sound'));
		addSwitch($('settings-section-sound'), {
			id: 'settings-quiet-screens',
			label: 'Quieter screen sound while someone talks',
			note: 'Turns shared screens down while a friend talks.',
			get: () => settings.get('quietScreens'),
			set: (on) => settings.set('quietScreens', on),
		});
		addSwitch($('settings-section-sound'), {
			id: 'settings-sounds',
			label: 'Join and stream sounds',
			note: 'Play a short sound when someone joins or starts sharing their screen.',
			get: () => settings.get('roomSounds'),
			quieted: () => focusMode.value.chimes,
			set: (on) => settings.set('roomSounds', on),
		});
		addSwitch($('settings-section-sound'), {
			id: 'settings-chat-sound',
			label: 'Chat message sound',
			note: 'A soft sound when someone else sends a message.',
			get: () => settings.get('chatSound'),
			quieted: () => focusMode.value.chimes,
			set: (on) => settings.set('chatSound', on),
		});
		if (canSpeak()) {
			this.addVoicePicker($('settings-section-sound'));
			this.addReadingVolume($('settings-section-sound'));
			addSwitch($('settings-section-sound'), {
				id: 'settings-tts-play',
				label: 'Play /tts messages',
				note: 'Read a message that starts with /tts aloud as it arrives; with /tts /code-aloud, '
					+ 'its code blocks too, all of each. The robot voice plays on the speakers above; the '
					+ 'computer\'s voices play on its default output.',
				get: () => settings.get('ttsPlay'),
				quieted: () => focusMode.value.reading,
				set: (on) => settings.set('ttsPlay', on),
			});
		}
		this.addComfort($('settings-section-sound'));
		this.addFocus();
		addSwitch($('settings-section-streaming'), {
			id: 'settings-saver',
			label: 'Bandwidth saver',
			note: 'Never pass on or convert streams for other viewers. Uses less upload.',
			get: () => settings.get('bandwidthSaver'),
			set: (on, current) => (current ? current.setBandwidthSaver(on)
				: settings.set('bandwidthSaver', on)),
		});
		// Stronger compression is how this browser sends a screen it shares. A browser that may
		// not share one (browser.js), or cannot encode AV1 or, on a GPU, HEVC
		// (engine.strongSupported), keeps the switch, off and out of use, with why. Where the GPU
		// has an AV1 or HEVC encoder (engine.strongHardware) it is on until the person says
		// otherwise; where the browser's own encoder would do the work on the CPU it is off until
		// they turn it on, beside a warning of what that costs (settings.js's `strongOn`).
		// `strongCodecs` is each quality's stronger codec here ('av01', 'hvc1', or '').
		this.strongAble = mayShareScreen;
		this.strongGpu = false;
		this.strongCpu = [];
		this.strongCodecs = [];
		// The codec the note names: the chosen quality's where the GPU encodes that, else the
		// first quality's that the GPU encodes.
		const strongCodec = () => {
			const chosen = this.strongCodecs[settings.get('quality')];
			return chosen && !this.strongCpu.includes(settings.get('quality')) ? chosen
				: this.strongCodecs.find((codec, index) => codec && !this.strongCpu.includes(index))
					|| 'av01';
		};
		const strong = addSwitch($('settings-section-streaming'), {
			id: 'settings-strong',
			label: 'Stronger compression',
			note: () => (!mayShareScreen ? STRONG_NO_SHARE : !this.strongAble ? NO_STRONG
				: !this.strongGpu ? strongLine('av01')
					: `${strongLine(strongCodec())} ${this.strongCpu.length ? GPU_MOST : GPU_ALL}`),
			warning: () => {
				if (!this.strongAble) return '';
				if (!this.strongGpu) return STRONG_CPU;
				const chosen = settings.get('quality');
				return strongOn(this.strongGpu) && this.strongCpu.includes(chosen)
					? strongCpuAt(chosen) : '';
			},
			get: () => this.strongAble && strongOn(this.strongGpu),
			set: (on, current) => (current ? current.setStrongCompression(on)
				: settings.set('strongChoice', on ? 'on' : 'off')),
		});
		strong.button.disabled = !mayShareScreen;
		if (mayShareScreen) {
			Promise.all([engine.strongSupported(), engine.strongHardware(),
				engine.encodePlaces()]).then(([able, gpu, places]) => {
				this.strongAble = able;
				this.strongGpu = able && gpu;
				this.strongCpu = places.flatMap((place, index) =>
					(place.strong === 'cpu' ? [index] : []));
				this.strongCodecs = places.map((place) => place.codec || '');
				strong.button.disabled = !able;
				strong.refresh();
			});
		}
		// Where the page's sound cannot be moved, there is nothing to pick or test.
		$('settings-speaker-field').hidden = !canPickSpeaker;
		this.bind();
	}

	bind() {
		const dialog = this.dialog;
		$('settings-form').addEventListener('submit', (event) => {
			event.preventDefault();
			this.finish();
		});
		$('settings-close').addEventListener('click', () => this.finish());
		// Esc: the name is applied first, and a name that could not be sent keeps it open.
		dialog.addEventListener('cancel', (event) => {
			event.preventDefault();
			this.finish();
		});
		// A click on the dimmed page around it closes it; one that started inside (selecting the
		// name, say) does not.
		dialog.addEventListener('pointerdown', (event) => {
			this.pressedOutside = event.target === dialog && this.outside(event);
		});
		dialog.addEventListener('click', (event) => {
			const outside = this.pressedOutside && event.target === dialog && this.outside(event);
			this.pressedOutside = false;
			if (outside) this.finish();
		});
		dialog.addEventListener('close', () => this.closed());
		this.name.addEventListener('keydown', (event) => {
			if (event.key !== 'Enter') return;
			// Enter applies the name and leaves the dialog open.
			event.preventDefault();
			this.applyName();
		});
		// Done and the close button apply the name themselves. Applying it as the field loses
		// the focus to a press on one of them can take the error line away, which on a short
		// window moves the button from under the pointer before the click lands. The press
		// comes before the blur in every browser; what the focus moves to (`relatedTarget`) is
		// not told in Safari.
		for (const id of ['settings-done', 'settings-close']) {
			$(id).addEventListener('pointerdown', () => {
				this.finishing = document.activeElement === this.name;
			});
		}
		this.name.addEventListener('blur', () => {
			const finishing = this.finishing;
			this.finishing = false;
			if (!finishing && dialog.open) this.applyName();
		});
		this.name.addEventListener('input', () => this.refreshSwitches());
		this.mic.addEventListener('change', () => this.pickMic(this.mic.value));
		this.speaker.addEventListener('change', () => this.pickSpeaker(this.speaker.value));
		$('settings-speaker-test').addEventListener('click', () => {
			this.selfCheck.halt();
			testSpeaker();
		});
		$('settings-report').addEventListener('click', () => this.copyReport());
		$('settings-devices-allow').addEventListener('click', async () => {
			if (!(await allowDevices())) toast(BLOCKED, true);
			this.list();
		});
	}

	get isOpen() {
		return this.dialog.open;
	}

	open() {
		if (this.dialog.open) return;
		this.finishing = false;
		this.opener = document.activeElement;
		this.applied = this.currentName();
		this.name.value = this.applied;
		this.say('');
		$('settings-focus-said').textContent = '';
		this.refreshSwitches();
		this.showDevices();
		$('settings-report').hidden = !this.room();
		this.unwatch = onDevicesChanged(() => this.list());
		this.dialog.showModal();
		this.list();
	}

	// Copies the room's connection report (report.js); where the browser will not, saves it as
	// a text file instead.
	async copyReport() {
		const room = this.room();
		if (!room) return;
		const text = room.report();
		try {
			await navigator.clipboard.writeText(text);
			toast(REPORT_COPIED);
		} catch (e) {
			const link = el('a', {href: URL.createObjectURL(new Blob([text], {type: 'text/plain'}))});
			link.download = 'connection-report.txt';
			link.click();
			setTimeout(() => URL.revokeObjectURL(link.href), 10000);
			toast(REPORT_SAVED);
		}
	}

	// Closes it without applying anything: the room it was opened in has ended.
	close() {
		if (this.dialog.open) this.dialog.close();
	}

	// Done, the close button, Esc or a click outside: the name is applied, and the dialog
	// closes unless the name could not be sent.
	finish() {
		this.finishing = false;
		if (this.applyName()) this.dialog.close();
	}

	// Stops whatever test sound plays, which lets the sound clock go.
	stopTests() {
		stopSpeakerTest();
		this.stopCeilingTest();
		this.stopVoiceTest();
	}

	closed() {
		this.selfCheck.drop();
		this.stopTests();
		// A test sound held the clock, which in the lobby nothing else stops. In a room the room
		// holds it, and this does nothing.
		rest();
		if (this.unwatch) this.unwatch();
		this.unwatch = null;
		this.listing++;
		$('settings-toasts').replaceChildren();
		this.say('');
		const opener = this.opener;
		this.opener = null;
		if (opener && opener.isConnected && opener.offsetParent !== null) opener.focus();
	}

	outside(event) {
		const box = this.dialog.getBoundingClientRect();
		return event.clientX < box.left || event.clientX > box.right
			|| event.clientY < box.top || event.clientY > box.bottom;
	}

	// The name this person goes by now: in the room, the room's; elsewhere the remembered one.
	currentName() {
		const room = this.room();
		const me = room && room.members.get(room.me);
		return cleanName(me ? me.name : settings.get('name'));
	}

	// The loudness ceiling (ceiling.js): a slider over its five steps, with a test sound. The
	// word for the step shows beside its name; moving the slider plays nothing.
	addCeiling(section) {
		const slider = el('input', {type: 'range', id: 'settings-ceiling', min: '0',
			max: String(STEPS.length - 1), step: '1'});
		slider.setAttribute('aria-describedby', 'settings-ceiling-note');
		const word = el('span', {className: 'field-word'});
		const button = el('button', {type: 'button', id: 'settings-ceiling-test',
			className: 'button'});
		let stop = null;
		const show = (playing) => {
			button.textContent = playing ? 'Stop the test' : 'Test';
			button.setAttribute('aria-label',
				playing ? 'Stop the test' : 'Test the loudness ceiling');
		};
		this.stopCeilingTest = () => {
			if (stop) stop();
			stop = null;
			show(false);
		};
		button.addEventListener('click', () => {
			if (stop) return this.stopCeilingTest();
			this.selfCheck.halt();
			show(true);
			const mine = testCeiling(() => {
				if (stop !== mine) return;
				stop = null;
				show(false);
			});
			stop = mine;
		});
		const refresh = () => {
			const {index, step} = ceiling;
			if (slider.value !== String(index)) slider.value = String(index);
			slider.setAttribute('aria-valuetext', step.word);
			word.textContent = step.word;
		};
		slider.addEventListener('input', () => {
			this.stopCeilingTest();
			ceiling.set(Number(slider.value));
		});
		ceiling.onChange(refresh);
		show(false);
		refresh();
		switches.push(refresh);
		section.append(el('div', {className: 'field', id: 'settings-ceiling-field'},
			el('div', {className: 'field-head'},
				el('label', {className: 'field-label', htmlFor: 'settings-ceiling',
					text: 'Loudness ceiling'}), word),
			el('div', {className: 'field-row'}, slider, button),
			el('p', {id: 'settings-ceiling-note', className: 'settings-note'},
				...CEILING_LINES.map((text) => el('span', {text})))));
	}

	// Focus (focus.js): what this person quiets, a section of its own.
	addFocus() {
		const said = $('settings-focus-said'), computer = window.matchMedia(MOTION);
		for (const [name, label] of Object.entries(FOCUS)) {
			if (name === 'reading' && !canSpeak()) continue;
			addSwitch($('settings-focus-switches'), {
				id: `settings-focus-${name}`,
				label,
				note: name === 'motion' ? () => (computer.matches ? ASKS_STILL : '') : undefined,
				describes: ['settings-focus-intro'],
				get: () => focusMode.value[name],
				set: (on) => {
					// So that a later All off is said again.
					if (on) said.textContent = '';
					focusMode.set(name, on);
				},
			});
		}
		$('settings-focus-off').addEventListener('click', () => {
			focusMode.allOff();
			said.textContent = ALL_OFF;
		});
		focusMode.onChange(() => this.refreshSwitches());
		computer.addEventListener('change', () => this.refreshSwitches());
	}

	// Sound comfort (comfort.js), the last part of Sound: how things sound, and cleaning up
	// friends' microphones.
	addComfort(section) {
		const part = el('div', {className: 'comfort', id: 'settings-comfort'},
			el('h4', {className: 'comfort-title', id: 'settings-comfort-title', text: 'Sound comfort'}),
			el('p', {className: 'settings-note', text: 'Changes only what you hear.'}));
		part.setAttribute('role', 'group');
		part.setAttribute('aria-labelledby', 'settings-comfort-title');
		part.append(el('h5', {className: 'comfort-head', text: 'How things sound'}));
		this.addWhich(part);
		for (const preset of PRESETS) this.addComfortSwitch(part, preset);
		part.append(el('h5', {className: 'comfort-head', text: 'Clean up friends\' mics'}));
		this.addComfortSwitch(part, {name: 'gate', label: 'Voice gate',
			note: 'Silences a friend\'s mic between their words.', worklet: true,
			what: 'Strictness', words: STRICTNESS, sliderName: 'Voice gate strictness'});
		this.addComfortSwitch(part, {name: 'denoise', label: 'Extra noise cancelling',
			note: 'Takes noise out of friends\' mics. Cleans up to 4 voices at a time.',
			needs: 'noise', sliderName: 'Noise cancelling strength'});
		section.append(part);
		comfort.onChange(() => this.refreshSwitches());
		onComfort(() => this.refreshSwitches());
	}

	addWhich(part) {
		const radios = WHICH.map((which) => {
			const radio = el('input', {type: 'radio', name: 'settings-which', value: which,
				id: `settings-which-${which}`});
			radio.addEventListener('change', () => comfort.set('which', which));
			return radio;
		});
		const set = el('fieldset', {className: 'comfort-which', id: 'settings-which'},
			el('legend', {text: 'Which sounds'}),
			...radios.map((radio) => el('label', {}, radio,
				el('span', {text: WHICH_WORDS[radio.value]}))));
		set.setAttribute('aria-describedby', 'settings-which-note');
		switches.push(() => {
			for (const radio of radios) radio.checked = radio.value === comfort.value.which;
		});
		switches.at(-1)();
		part.append(set, el('p', {id: 'settings-which-note', className: 'settings-note',
			text: COMPUTER_VOICES}));
	}

	// One of Sound comfort's switches, and its slider, there only while it is on. `worklet` for one
	// that needs the comfort worklet and `needs` for one that needs noise cancelling; `words` for
	// the slider's three steps.
	addComfortSwitch(part, {name, label, note, worklet, needs = worklet ? 'worklet' : '',
		what = 'Strength', words = STRENGTHS, sliderName = `${label} strength`}) {
		const cannot = () => !!needs && unable(needs);
		const id = `settings-comfort-${name}`;
		const {button} = addSwitch(part, {
			id,
			label,
			note: () => (cannot() ? CANNOT_SAY[needs] : note),
			warning: () => (needs && !cannot() && comfort.value[name].on
				&& comfortState[needs] === 'failed' ? FAILED_SAY[needs] : ''),
			get: () => !cannot() && comfort.value[name].on,
			set: (on) => comfort.set(name, {on}),
		});
		const slider = el('input', {type: 'range', id: `${id}-step`, min: '0', max: '2', step: '1'});
		slider.setAttribute('aria-label', sliderName);
		const word = el('span', {className: 'field-word'});
		slider.addEventListener('input', () => comfort.set(name, {step: Number(slider.value)}));
		const field = el('div', {className: 'field comfort-step'},
			el('div', {className: 'field-head'},
				el('label', {className: 'field-label', htmlFor: slider.id, text: what}), word),
			slider);
		part.append(field);
		switches.push(() => {
			button.disabled = cannot();
			const {on, step} = comfort.value[name];
			const shown = on && !cannot();
			// Another tab turned it off under a focused slider: the switch takes the focus.
			if (!shown && document.activeElement === slider) button.focus();
			field.hidden = !shown;
			if (slider.value !== String(step)) slider.value = String(step);
			slider.setAttribute('aria-valuetext', words[step]);
			word.textContent = words[step];
		});
		switches.at(-1)();
	}

	// Your own microphone: noise cancelling, Only send my voice, and the self-check.
	addNoise(section) {
		const part = el('div', {className: 'noise', id: 'settings-noise'});
		part.setAttribute('role', 'group');
		part.setAttribute('aria-labelledby', 'settings-noise-title');
		part.append(el('h4', {className: 'comfort-title', id: 'settings-noise-title',
			text: 'Noise cancelling'}));
		section.append(part);
		this.addLevels(part);
		addSwitch(part, {
			id: 'settings-only-voice',
			label: 'Only send my voice',
			note: () => (unable('worklet') ? CANNOT_SAY.worklet : 'Closes your mic between words'),
			warning: () => (micCleanup.value.gate.on && micStages.gate === 'failed'
				? FAILED_SAY.worklet : ''),
			get: () => !unable('worklet') && micCleanup.value.gate.on,
			set: (on) => micCleanup.set('gate', {on}),
		});
		const button = part.querySelector('#settings-only-voice');
		const best = el('p', {id: 'settings-works-best', className: 'settings-note noise-extra',
			text: WORKS_BEST});
		const slider = el('input', {type: 'range', id: 'settings-strictness', min: '0', max: '2',
			step: '1'});
		slider.setAttribute('aria-label', 'Strictness');
		const word = el('span', {className: 'field-word'});
		slider.addEventListener('input',
			() => micCleanup.set('gate', {step: Number(slider.value)}));
		const field = el('div', {className: 'field comfort-step'},
			el('div', {className: 'field-head'},
				el('label', {className: 'field-label', htmlFor: slider.id, text: 'Strictness'}), word),
			slider);
		part.append(best, field);
		switches.push(() => {
			button.disabled = unable('worklet');
			const {on, step} = micCleanup.value.gate;
			const shown = on && !button.disabled;
			// Another tab turned it off under a focused slider: the switch takes the focus.
			if (!shown && document.activeElement === slider) button.focus();
			field.hidden = !shown;
			best.hidden = settings.get('noiseCancel');
			if (slider.value !== String(step)) slider.value = String(step);
			slider.setAttribute('aria-valuetext', STRICTNESS[step]);
			word.textContent = STRICTNESS[step];
		});
		switches.at(-1)();
		micCleanup.onChange(() => this.refreshSwitches());
		onStages(() => this.refreshSwitches());
		this.addSelfCheck(part);
	}

	// Standard, Advanced, or Off, and how far Advanced's download is.
	addLevels(part) {
		const radios = Object.keys(LEVEL_WORDS).map((level) => {
			const radio = el('input', {type: 'radio', name: 'settings-level', value: level,
				id: `settings-level-${level}`});
			radio.addEventListener('change', () => this.pickLevel(level));
			return radio;
		});
		const group = el('div', {className: 'levels', id: 'settings-levels'},
			...radios.map((radio) => el('label', {className: 'level'}, radio,
				el('span', {text: LEVEL_WORDS[radio.value]}))));
		group.setAttribute('role', 'radiogroup');
		group.setAttribute('aria-labelledby', 'settings-noise-title');
		group.setAttribute('aria-describedby', 'settings-level-note settings-level-download');
		const download = el('p', {id: 'settings-level-download', className: 'settings-note'});
		part.append(group, el('p', {id: 'settings-level-note', className: 'settings-note',
			text: LEVEL_NOTE}), download);
		// Whether Advanced's files are kept here, asked when the dialog opens and as they load.
		let stored = true, asked = '';
		const words = () => {
			const {state, fraction} = advancedStatus();
			if (state === 'loading') return `Advanced ${Math.floor(fraction * 100)}%`;
			return stored ? '' : NEEDS_DOWNLOAD;
		};
		this.drawLevels = (ask = false) => {
			const chosen = settings.get('noiseCancel') ? settings.get('noiseLevel') : 'off';
			for (const radio of radios) {
				radio.checked = radio.value === chosen;
				radio.disabled = !canShareMic();
			}
			const {state} = advancedStatus();
			if (ask || state !== asked) {
				asked = state;
				advancedStored().then((kept) => {
					stored = kept;
					this.drawLevels();
				});
			}
			const text = words();
			if (download.textContent !== text) download.textContent = text;
			download.hidden = !text;
		};
		switches.push(() => this.drawLevels());
		this.drawLevels(true);
	}

	pickLevel(level) {
		const room = this.room(), on = level !== 'off';
		const kept = on ? level : settings.get('noiseLevel');
		if (room) room.setNoiseCancel(on, kept);
		else {
			settings.set('noiseCancel', on);
			settings.set('noiseLevel', kept);
			// The lobby's self-check may have a microphone open.
			this.selfCheck.got?.capture.denoise(on, kept, true);
		}
		this.refreshSwitches();
	}

	// Record 5 seconds of your sent sound, and hear it (self-check.js).
	addSelfCheck(part) {
		const toastBad = (text) => toast(text, true);
		const check = new SelfCheck({
			open: opener(() => this.room(), {
				onStageFail: () => toastBad(GATE_FAILED),
				// The lobby's microphone: a room's own says these itself (room.js).
				onTrouble: (why) => {
					settings.set('noiseLevel', 'standard');
					toastBad(ADVANCED_SAY[why] || ADVANCED_SAY.failed);
					this.refreshSwitches();
				},
				onNotice: (text) => {
					toastBad(text);
					this.refreshSwitches();
				},
			}),
			current: () => this.room()?.mic || null,
		});
		this.selfCheck = check;
		const title = el('span', {className: 'self-title', id: 'settings-self-title'});
		const main = el('button', {type: 'button', id: 'settings-self-main', className: 'button'});
		const again = el('button', {type: 'button', id: 'settings-self-again', className: 'button',
			text: 'Record again'});
		const progress = el('progress', {className: 'self-progress', id: 'settings-self-progress'});
		const lines = el('div', {className: 'self-lines settings-note', id: 'settings-self-lines'});
		const live = el('p', {className: 'visually-hidden', id: 'settings-self-live'});
		live.setAttribute('aria-live', 'polite');
		part.append(el('div', {className: 'self-check'},
			el('div', {className: 'self-row'}, title,
				el('div', {className: 'self-buttons'}, main, again)),
			progress, lines, live));
		// The test sounds and a recording would be heard in each other.
		main.addEventListener('click', () => {
			if (check.phase === 'ready') {
				this.stopTests();
				check.start();
			} else if (check.phase === 'recorded') {
				this.stopTests();
				check.playRecording();
			} else if (check.phase === 'playing') check.stopPlaying();
			else check.stopRecording();
		});
		again.addEventListener('click', () => {
			this.stopTests();
			check.start();
		});
		let last = '';
		const draw = () => {
			const {phase} = check;
			const cannot = unable('worklet') || !canShareMic();
			const [words, name] = SELF_BUTTONS[phase];
			if (title.textContent !== SELF_TITLES[phase]) title.textContent = SELF_TITLES[phase];
			if (main.textContent !== words) main.textContent = words;
			main.setAttribute('aria-label', name);
			main.disabled = cannot;
			main.classList.toggle('primary', phase === 'recorded');
			const more = phase === 'recorded' || phase === 'playing';
			// It goes as the recording starts: the button that took its place takes the focus.
			if (!more && document.activeElement === again) main.focus();
			again.hidden = !more;
			const running = phase === 'waiting' || phase === 'recording' || phase === 'playing';
			progress.hidden = !running;
			progress.max = check.of || 1;
			progress.value = check.done;
			progress.setAttribute('aria-label', phase === 'playing' ? 'Playback' : 'Recording');
			progress.setAttribute('aria-valuetext',
				`${Math.round(check.done)} of ${Math.round(check.of)} seconds`);
			const room = this.room();
			const sending = !!room && room.captures.has('mic');
			const said = cannot ? [CANNOT_SAY.worklet] : [
				sending && (phase === 'waiting' || phase === 'recording') ? FRIENDS_HEAR : '',
				sending && phase === 'playing' ? MIC_PAUSED : '',
				check.fellBack && (phase === 'recorded' || phase === 'playing') ? FELL_BACK : '',
			].filter(Boolean);
			if (lines.dataset.said !== said.join('|')) {
				lines.dataset.said = said.join('|');
				lines.replaceChildren(...said.map((text) => el('p', {text})));
			}
			const now = [SELF_SAYS[phase] || '', ...said].filter(Boolean).join('. ');
			if (now !== last) {
				last = now;
				live.textContent = now;
			}
		};
		check.onChange = draw;
		check.onError = (error) => toastBad(captureTrouble(error, 'mic') || NO_RECORDING);
		this.drawSelf = draw;
		switches.push(draw);
		draw();
	}

	// Every upkeep tick while it is open (main.js): the download's and the self-check's progress.
	tick() {
		this.drawLevels();
		this.selfCheck.tick();
		this.drawSelf();
	}

	// The voice a chat message is read aloud in: the robot voice, the computer's default, or any
	// voice this browser lists, which on Windows includes every voice installed on the computer.
	addVoicePicker(section) {
		const select = el('select', {id: 'settings-voice'});
		const speaker = new Speaker();
		const fill = () => {
			const saved = settings.get('voiceId');
			const choices = canUseSystem()
				? [{uri: SYSTEM_VOICE, label: 'Computer\'s default voice'}, ...voiceChoices()] : [];
			select.replaceChildren(el('option', {value: '', text: 'Robot (default)'}),
				...choices.map((choice) => el('option', {value: choice.uri, text: choice.label})));
			select.value = choices.some((choice) => choice.uri === saved) ? saved : '';
		};
		select.addEventListener('change', () => settings.set('voiceId', select.value));
		this.stopVoiceTest = () => {
			if (speaker.speaking) speaker.stop();
		};
		const test = el('button', {type: 'button', id: 'settings-voice-test', className: 'button',
			title: 'Read a short line in this voice', text: 'Test',
			on: {click: () => {
				this.stopVoiceTest();
				// The robot voice plays on the page's clock, so it holds it until it ends, as the other
				// test sounds do (devices.js). The computer's voices don't.
				if (!select.value || !canUseSystem()) steady(true, 'test-voice');
				this.selfCheck.halt();
				speaker.speak([{text: 'Hey y\'all, watch this.', pitch: 1, rate: 1, volume: 1}],
					() => steady(false, 'test-voice'), select.value, settings.get('ttsVolume'));
			}}});
		section.append(el('div', {className: 'field', id: 'settings-voice-field'},
			el('label', {className: 'field-label', htmlFor: 'settings-voice',
				text: 'Voice for reading messages aloud'}),
			el('div', {className: 'field-row'}, select, test)));
		fill();
		// A browser may list its voices only after it starts, and says when it has.
		if (canUseSystem() && window.speechSynthesis.addEventListener) {
			window.speechSynthesis.addEventListener('voiceschanged', fill);
		}
	}

	// How loud messages are read aloud; the speech's own volume, so the computer's stays.
	addReadingVolume(section) {
		const percent = () => `${Math.round(settings.get('ttsVolume') * 100)}%`;
		const slider = el('input', {type: 'range', id: 'settings-tts-volume', min: '0', max: '100',
			step: '5'});
		slider.value = String(Math.round(settings.get('ttsVolume') * 100));
		const value = el('span', {className: 'volume-value', text: percent()});
		slider.addEventListener('input', () => {
			settings.set('ttsVolume', Number(slider.value) / 100);
			value.textContent = percent();
		});
		section.append(el('div', {className: 'field', id: 'settings-tts-volume-field'},
			el('label', {className: 'field-label', htmlFor: 'settings-tts-volume',
				text: 'Reading volume'}),
			el('div', {className: 'volume'}, slider, value)));
	}

	askNameNote() {
		const name = cleanName(this.name.value) || this.currentName();
		return name ? `When off, an invite link takes you straight into the room as ${name}.`
			: 'When off, an invite link takes you straight into the room under the last name you '
				+ 'used.';
	}

	refreshSwitches() {
		for (const refresh of switches) refresh();
	}

	say(text) {
		this.error.textContent = text;
		this.error.hidden = !text;
	}

	// Applies the name typed. An empty one is not taken: the field goes back to the name in
	// use. Returns false only when the room could not be asked, keeping what was typed. In a
	// room the name changes once the server has taken it; one it does not take comes back to
	// `refused`.
	applyName() {
		const typed = cleanName(this.name.value);
		if (!typed) {
			this.name.value = this.applied || this.currentName();
			this.say('');
			this.refreshSwitches();
			return true;
		}
		if (typed === this.applied) {
			this.name.value = typed;
			this.say('');
			return true;
		}
		const room = this.room();
		if (room) {
			if (!room.rename(typed)) {
				this.say('The server could not be reached. Try again in a moment.');
				return false;
			}
		} else {
			settings.set('name', typed);
			this.renamed(typed);
		}
		this.applied = typed;
		this.name.value = typed;
		this.say('');
		this.refreshSwitches();
		return true;
	}

	// The server took a name for this person. While that is the one typed, nothing is wrong
	// with it any more.
	named(name) {
		if (!this.dialog.open || cleanName(this.name.value) !== name) return;
		this.applied = name;
		this.say('');
		this.refreshSwitches();
	}

	// The server did not take the name asked for: the person keeps the one they had. The line
	// under the field says why and what was typed stays, to change and send again; with the
	// dialog already closed a toast says it.
	refused(reason) {
		const text = ERROR_TEXT[reason] || ERROR_TEXT.invalid_name;
		if (!this.dialog.open) {
			toast(text, true);
			return;
		}
		this.applied = this.currentName();
		this.say(text);
		this.refreshSwitches();
	}

	// The device lists, read again from the browser.
	async list() {
		const ticket = ++this.listing;
		const found = await listDevices();
		if (ticket !== this.listing || !this.dialog.open) return;
		this.found = found;
		this.showDevices();
	}

	// The microphone open now, on or off; otherwise the one remembered.
	micInUse() {
		const room = this.room();
		const capture = room && room.mic;
		if (!capture) return settings.get('micId');
		const id = capture.deviceId;
		return id === 'default' ? '' : id;
	}

	// The speakers the page's sound plays on now: the remembered ones may be unplugged, or
	// refused, and the system default playing instead.
	speakerInUse() {
		const id = outputId();
		return id === null ? settings.get('speakerId') : id;
	}

	showDevices() {
		const {mics, speakers, named, withheld} = this.found;
		fill(this.mic, mics, this.micInUse());
		if (canPickSpeaker) fill(this.speaker, speakers, this.speakerInUse());
		$('settings-devices-note').hidden = named && !withheld;
	}

	async pickMic(id) {
		const room = this.room();
		if (!room) {
			settings.set('micId', id);
			return;
		}
		if (!(await room.setMic(id))) toast('That microphone could not be opened.', true);
		if (this.dialog.open) this.showDevices();
	}

	async pickSpeaker(id) {
		if (!(await setSpeaker(id))) {
			toast('Those speakers could not be used, so the system default is playing.', true);
		}
		if (this.dialog.open) this.showDevices();
	}
}
