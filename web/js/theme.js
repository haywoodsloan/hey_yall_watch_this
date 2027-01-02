// The color theme: read, applied, and kept. A classic script in the head, before the
// stylesheet, so a chosen theme is in place before anything is drawn (the page's CSP allows no
// inline script). The palettes are in css/app.css; `ui/theme-picker.js` is the picker.
//
// The choice is its own key in `localStorage`, not one of settings.js's: an open tab rewrites
// that whole object from what it loaded, which would put an old theme back.

(() => {
	const KEY = 'hywt.theme';
	// Each theme's `bg`, for `theme-color`, which is set before the stylesheet loads. These are
	// also the only ids there are.
	const BG = {
		dark: '#0e1014',
		'soft-dark': '#1c1d20',
		monokai: '#272822',
		dracula: '#21222c',
		'one-dark': '#21252b',
		'solarized-dark': '#002b36',
		'solarized-light': '#fdf6e3',
		synthwave: '#1a1030',
		forest: '#0f1a14',
		ocean: '#0a1622',
		sunset: '#1f1220',
	};
	const DEFAULT = 'dark';
	const known = (id) => typeof id === 'string' && Object.hasOwn(BG, id);
	let current;

	// The theme kept, or Dark for anything else; null where the browser refuses storage.
	const read = () => {
		try {
			const id = localStorage.getItem(KEY);
			return known(id) ? id : DEFAULT;
		} catch (e) {
			return null;
		}
	};

	const apply = (id) => {
		const root = document.documentElement;
		// After load, nothing eases from one theme to the next (css/app.css): the styles are
		// worked out again while `data-theming` holds every transition off.
		const after = current !== undefined;
		current = id;
		if (after) root.dataset.theming = '';
		root.dataset.theme = id;
		document.querySelector('meta[name="color-scheme"]').content =
			id === 'solarized-light' ? 'light' : 'dark';
		document.querySelector('meta[name="theme-color"]').content = BG[id];
		if (after) {
			void root.offsetWidth;
			delete root.dataset.theming;
		}
		window.dispatchEvent(new Event('hywt-theme'));
	};

	// What another tab chose, or what was chosen while this one was in the back/forward cache.
	const follow = () => {
		const id = read();
		if (id !== null) apply(id);
	};

	apply(read() || DEFAULT);
	window.addEventListener('storage', (event) => {
		if (event.key === KEY || event.key === null) follow();
	});
	window.addEventListener('pageshow', (event) => {
		if (event.persisted) follow();
	});

	window.hywtTheme = {
		get: () => current,
		set: (id) => {
			if (!known(id)) return;
			apply(id);
			try {
				localStorage.setItem(KEY, id);
			} catch (e) {
				// The choice then lasts as long as this page.
			}
		},
	};
})();
