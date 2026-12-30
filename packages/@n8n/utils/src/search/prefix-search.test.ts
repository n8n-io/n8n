import { filterByPrefix } from './prefix-search';

describe('filterByPrefix', () => {
	const items = [
		{ id: 'lineNotify', name: 'Line Notify OAuth2 API' },
		{ id: 'nocoDb', name: 'NocoDB' },
		{ id: 'notion', name: 'Notion API' },
		{ id: 'serviceNow', name: 'ServiceNow OAuth2 API' },
		{ id: 'slack', name: 'Slack' },
		{ id: 'snowflake', name: 'Snowflake' },
	];

	it('returns a shallow copy of all items in original order for a blank query', () => {
		const emptyResult = filterByPrefix(items, '', (item) => item.name);
		expect(emptyResult).toEqual(items);
		expect(emptyResult).not.toBe(items);
		expect(filterByPrefix(items, '   ', (item) => item.name)).toEqual(items);
	});

	it('ranks prefix matches before substring matches and preserves relative order inside each tier', () => {
		const result = filterByPrefix(items, 'NO', (item) => item.name);

		expect(result.map((item) => item.id)).toEqual([
			'nocoDb',
			'notion',
			'lineNotify',
			'serviceNow',
			'snowflake',
		]);
	});

	it('trims surrounding whitespace from the query', () => {
		const result = filterByPrefix(items, '  no  ', (item) => item.name);

		expect(result.map((item) => item.id)).toEqual([
			'nocoDb',
			'notion',
			'lineNotify',
			'serviceNow',
			'snowflake',
		]);
	});

	it('keeps multi-word substring matches available below prefix matches', () => {
		const sheetItems = [
			{ id: 'googleSheets', name: 'Google Sheets OAuth2 API' },
			{ id: 'sheetDb', name: 'SheetDB API' },
			{ id: 'smartsheet', name: 'Smartsheet API' },
		];

		expect(filterByPrefix(sheetItems, 'Sheets', (item) => item.name).map((i) => i.id)).toEqual([
			'googleSheets',
		]);
		expect(filterByPrefix(sheetItems, 'Sheet', (item) => item.name).map((i) => i.id)).toEqual([
			'sheetDb',
			'googleSheets',
			'smartsheet',
		]);
	});

	it('returns an empty array when no item matches', () => {
		expect(filterByPrefix(items, 'zzz', (item) => item.name)).toEqual([]);
	});
});
