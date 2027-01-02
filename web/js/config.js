// Where the server is. By default the page talks to the origin that served it; a copy of the
// site hosted elsewhere names its server in <meta name="hywt-server" content="wss://host">.

import {FEEDBACK_PATH, MEDIA_PATH, SIGNAL_PATH} from './net/protocol.js';

const named = () => {
	const meta = document.querySelector('meta[name="hywt-server"]');
	const value = meta ? String(meta.getAttribute('content') || '').trim() : '';
	return /^wss?:\/\/[^/\s]+$/.test(value) ? value : '';
};
const base = named() || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

export const SIGNAL_URL = base + SIGNAL_PATH;
export const MEDIA_URL = base + MEDIA_PATH;
export const FEEDBACK_URL = base + FEEDBACK_PATH;
