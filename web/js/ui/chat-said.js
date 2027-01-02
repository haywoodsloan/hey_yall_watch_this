// The words for the chat's hidden live region (`#chat-said`), which speaks for polls and
// pictures once each, and only for what happens live: a poll's and a picture's own nodes are
// silent in the chat's log.

const owner = (name) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);
const listed = (names) => (names.length < 3 ? names.join(' and ')
	: `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`);

// A new poll.
export const pollSaid = (name, {question, choices}) => {
	const asked = `${owner(name)} poll: ${question}`;
	const count = choices.length;
	return count ? `${asked} ${count} ${count === 1 ? 'choice' : 'choices'}: ${choices.join(', ')}`
		: asked;
};

export const pictureSaid = (name) => `${name} sent a picture`;

// A poll that closed, with each choice's count.
export const closedSaid = (question, choices, counts) => {
	const most = Math.max(0, ...counts);
	const winners = most ? choices.filter((choice, index) => counts[index] === most) : [];
	return `Poll closed: ${question} ${winners.length
		? `Most votes: ${listed(winners)}, ${most}.` : 'No votes.'}`;
};
