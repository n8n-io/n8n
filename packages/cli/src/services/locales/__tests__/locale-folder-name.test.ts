import { parseLocaleFolderName } from '../locale-folder-name';

describe('parseLocaleFolderName', () => {
	it.each([
		['de', { status: 'ok', code: 'de', isCanonical: true, hasDisplayName: true }],
		['pt-BR', { status: 'ok', code: 'pt-BR', isCanonical: true, hasDisplayName: true }],
		['pt-br', { status: 'ok', code: 'pt-BR', isCanonical: false, hasDisplayName: true }],
		['xx', { status: 'ok', code: 'xx', isCanonical: true, hasDisplayName: false }],
		[
			'de-DE-u-co-phonebk',
			{ status: 'ok', code: 'de-DE-u-co-phonebk', isCanonical: true, hasDisplayName: false },
		],
		['pt_BR', { status: 'malformed', suggestion: 'pt-BR' }],
		['german', { status: 'malformed' }],
		['not a tag', { status: 'malformed' }],
		['en', { status: 'english' }],
		['EN', { status: 'english' }],
	])('parses the folder name "%s"', (name, expected) => {
		expect(parseLocaleFolderName(name)).toEqual(expected);
	});
});
