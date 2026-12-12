export type LocaleFolderName =
	| { status: 'malformed'; suggestion?: string }
	| { status: 'english' }
	| { status: 'ok'; code: string; isCanonical: boolean; hasDisplayName: boolean };

/**
 * Returns the canonical form of a language tag, or `undefined` if the tag is not usable as a
 * locale code.
 */
export function toLocaleCode(tag: string): string | undefined {
	let code: string;
	try {
		[code] = Intl.getCanonicalLocales(tag);
	} catch {
		return undefined;
	}

	// BCP 47 permits a language subtag of 5 to 8 letters, so `Intl` accepts a word such as
	// `german`. No such subtag is registered. A language code has two or three letters.
	const [language] = code.split('-');
	if (language.length < 2 || language.length > 3) return undefined;

	return code;
}

function hasDisplayName(code: string): boolean {
	try {
		const names = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
		return names.of(code) !== undefined;
	} catch {
		// `Intl.DisplayNames` rejects some well-formed tags, for example a tag with an extension.
		return false;
	}
}

/** Decides whether the name of a folder in the locales folder is a locale code. */
export function parseLocaleFolderName(name: string): LocaleFolderName {
	const code = toLocaleCode(name);

	if (code === undefined) {
		const suggestion = toLocaleCode(name.replaceAll('_', '-'));
		return suggestion === undefined ? { status: 'malformed' } : { status: 'malformed', suggestion };
	}

	if (code === 'en') return { status: 'english' };

	return { status: 'ok', code, isCanonical: code === name, hasDisplayName: hasDisplayName(code) };
}
