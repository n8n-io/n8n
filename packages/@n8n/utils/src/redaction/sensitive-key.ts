// A bare `token` counts as a suffix after any separator (`bot_token`, `x.token`,
// `auth:token`). It does not count as a prefix (`token_type`, `token_count`) or
// inside a word (`mytoken`).
export const SENSITIVE_KEY_PATTERN =
	/(api[_-]?key|private[_-]?key|authorization|bearer|cookie|credentials?|password|passwd|secret|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?token|auth[_-]?token|(?:^|[^a-z0-9])token$)/i;

export function isSensitiveKey(key: string): boolean {
	return SENSITIVE_KEY_PATTERN.test(key);
}

// Birth-date field names in common languages. `dob` and `bday` must stand
// alone (after camelCase is split), so `adobe` does not match.
const BIRTH_DATE_KEY_PATTERN =
	/birth|(?:^|[^a-z])(?:dob|bday)(?:[^a-z]|$)|geburt|naissance|nacimiento|nasc(?:ita|imento)|syntym|f[øo]dsel|f[öo]delse|geboorte|urodzeni/i;

/** True for a field that holds a date of birth, whatever the value looks like. */
export function isBirthDateKey(key: string): boolean {
	// Split camelCase (`userDob`) and an acronym before a word (`DOBDate`).
	const words = key
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
	return BIRTH_DATE_KEY_PATTERN.test(words);
}
