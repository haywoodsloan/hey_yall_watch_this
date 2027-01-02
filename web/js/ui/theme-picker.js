// Appearance in Settings: the themes' radio buttons. js/theme.js, which ran before any module,
// applies and keeps the choice, and says `hywt-theme` on every change, from this tab or another.

// Checks the applied theme's radio in `section` and chooses the one picked. Where the script
// did not load there is nothing to choose, and the section is hidden.
export const themePicker = (section) => {
	const theme = window.hywtTheme;
	if (!theme) {
		section.hidden = true;
		return;
	}
	const check = () => {
		section.querySelector(`input[value="${theme.get()}"]`).checked = true;
	};
	// The script's first event came before this could listen.
	check();
	window.addEventListener('hywt-theme', check);
	section.addEventListener('change', (event) => theme.set(event.target.value));
	section.addEventListener('keydown', (event) => {
		// Enter would submit the form, which closes Settings. A held arrow key moves once: with
		// Solarized Light among dark themes, moving on would flash the page.
		if (event.key === 'Enter' || (event.repeat && event.key.startsWith('Arrow'))) {
			event.preventDefault();
		}
	});
};
