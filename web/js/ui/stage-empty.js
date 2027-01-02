// What the stage says while it shows no screen (Sloan, 2026-12-18): that nobody shares one,
// that only this person does with See my screen off, or that this person has hidden every
// screen shared. Words only, so they can be tested without a page.
//
// `sharing` is whether this person shares a screen they do not see here, `hidden` how many
// screens of others they have hidden, and `popped` how many are in windows of their own, with
// which the stage holds only its chips and says nothing: any of these words would be wrong. On a
// TV (`tv`), which shares nothing, it says only what the person there waits for, or with `aside`
// screens left out there (hidden, or of someone blocked: ui/tv-people.js), how to show one
// again. The words point at what brings a screen back: the stage's
// "Show" chip at the top right, and See my screen in the toolbar.

const INVITE = 'invite people with the link above.';

export const stageEmpty = (sharing = false, hidden = 0, popped = 0, tv = false, aside = 0) => {
	if (popped) return {title: '', hint: ''};
	if (tv && aside) {
		return {title: aside === 1 ? 'The only screen being shared is hidden on this TV'
			: `All ${aside} screens being shared are hidden on this TV`,
		hint: 'Press OK, then People, to show one again.'};
	}
	if (tv) {
		return {title: 'Nobody is sharing a screen yet',
			hint: 'It shows here as soon as someone in the room shares theirs.'};
	}
	if (!hidden && !sharing) {
		return {title: 'Nobody is sharing a screen yet', hint: `Share yours, or ${INVITE}`};
	}
	if (!hidden) {
		return {title: 'Nobody else is sharing a screen yet',
			hint: `Yours is shared but not shown here. Turn on See my screen to see it, or ${INVITE}`};
	}
	const one = hidden === 1, show = `Click ${one ? 'Show' : 'Show all'} at the top right`;
	if (sharing) {
		return {title: 'You\'ve hidden every screen, including yours',
			hint: `${show} to see ${one ? 'the other one' : 'the others'} again, and turn on See my `
				+ 'screen to see yours.'};
	}
	return {title: one ? 'You\'ve hidden the only screen being shared'
		: `You've hidden all ${hidden} screens being shared`,
	hint: `${show} to see ${one ? 'it' : 'them'} again.`};
};
