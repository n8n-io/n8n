/**
 * A short name for a kept example, derived from its first user message. The backend has no short
 * case name yet, so the page writes one: the first clause, with a greeting dropped, cut at a word.
 */
const MAX_LENGTH = 64;
const GREETING = /^(hi|hello|hey|good (morning|afternoon|evening)|dear [^,]+)[,!.\s]+/i;
const CLAUSE_END = /[.?!;:\n]|,\s|\s[–—-]\s|\s(and|but|so|because)\s/i;

export function shortCaseTitle(message: string, maxLength = MAX_LENGTH): string {
	let text = message.trim().replace(/\s+/g, ' ');
	text = text.replace(GREETING, '').trim();

	const end = text.search(CLAUSE_END);
	// A clause that is too short ("Hi team") says nothing: keep more words then.
	if (end >= 12) text = text.slice(0, end);
	text = text.replace(/[\s,;:–—-]+$/, '');

	if (text.length > maxLength) {
		const cut = text.slice(0, maxLength);
		const space = cut.lastIndexOf(' ');
		text = `${(space > maxLength / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '')}…`;
	}

	if (!text) return message.trim().slice(0, maxLength);
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "openai/gpt-6.1-terra@cred" → "gpt-6.1-terra". */
export function shortModelKey(key: string): string {
	return (key.split('/').pop() ?? key).split('@')[0];
}
