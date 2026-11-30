import { comparePrefixMatch, filterByPrefix, getPrefixMatchRank } from './prefix-search';

describe('getPrefixMatchRank', () => {
	it('returns 0 for blank queries', () => {
		expect(getPrefixMatchRank('', 'Notion API')).toBe(0);
		expect(getPrefixMatchRank('   ', 'Notion API')).toBe(0);
	});

	it('returns 0 for a case-insensitive prefix match and trims surrounding whitespace', () => {
		expect(getPrefixMatchRank('NO', 'Notion API')).toBe(0);
		expect(getPrefixMatchRank('  no  ', 'Notion API')).toBe(0);
	});

	it('returns the index of the first field that starts with the query', () => {
		expect(getPrefixMatchRank('no', ['Production key', 'Notion API'])).toBe(1);
		expect(getPrefixMatchRank('no', ['Line Notify', 'Notion API'])).toBe(1);
		expect(getPrefixMatchRank('no', ['Notion key', 'Line Notify'])).toBe(0);
	});

	it('returns a higher rank for substring matches than any prefix match', () => {
		const prefixRank = getPrefixMatchRank('no', ['Production key', 'Notion API']);
		const substringRank = getPrefixMatchRank('no', ['Line Notify']);

		expect(substringRank).toBeGreaterThan(prefixRank);
		expect(substringRank).toBe(getPrefixMatchRank('no', ['Line Notify', 'Personal']));
	});

	it('returns -1 when no field matches and ignores null or undefined fields', () => {
		expect(getPrefixMatchRank('no', 'Slack')).toBe(-1);
		expect(getPrefixMatchRank('no', [null, undefined, ''])).toBe(-1);
		expect(getPrefixMatchRank('no', [null, undefined, 'Notion'])).toBe(2);
	});
});

describe('comparePrefixMatch', () => {
	it('returns 0 when the query is blank or ranks match', () => {
		expect(comparePrefixMatch('', 'Line Notify', 'Notion API')).toBe(0);
		expect(comparePrefixMatch('   ', 'Line Notify', 'Notion API')).toBe(0);
		expect(comparePrefixMatch('no', 'NocoDB', 'Notion API')).toBe(0);
		expect(comparePrefixMatch('no', 'Line Notify', 'Snowflake')).toBe(0);
	});

	it('orders prefix matches ahead of substring matches and non-matches', () => {
		expect(comparePrefixMatch('no', 'Notion API', 'Line Notify')).toBeLessThan(0);
		expect(comparePrefixMatch('no', 'Line Notify', 'Notion API')).toBeGreaterThan(0);
		expect(comparePrefixMatch('no', 'Line Notify', 'Slack')).toBeLessThan(0);
		expect(comparePrefixMatch('no', 'Slack', 'Line Notify')).toBeGreaterThan(0);
	});

	it('orders primary field prefix matches ahead of secondary field prefix matches', () => {
		expect(
			comparePrefixMatch('no', ['Notion key', 'Notion API'], ['Prod key', 'Notion API']),
		).toBeLessThan(0);
		expect(
			comparePrefixMatch('no', ['Prod key', 'Notion API'], ['Line Notify', 'Line Notify']),
		).toBeLessThan(0);
	});
});

describe('filterByPrefix', () => {
	const items = [
		{ id: 'lineNotify', name: 'Line Notify OAuth2 API', group: 0 },
		{ id: 'nocoDb', name: 'NocoDB', group: 0 },
		{ id: 'notion', name: 'Notion API', group: 0 },
		{ id: 'serviceNow', name: 'ServiceNow OAuth2 API', group: 0 },
		{ id: 'slack', name: 'Slack', group: 0 },
		{ id: 'snowflake', name: 'Snowflake', group: 0 },
	];

	it('returns all items in original order for a blank query', () => {
		expect(filterByPrefix(items, '', (item) => item.name)).toEqual(items);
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

	it('ranks prefix matches inside each group when groupRank is provided', () => {
		const grouped = [
			{ id: 'lineNotify', name: 'Line Notify OAuth2 API', group: 0 },
			{ id: 'notion', name: 'Notion API', group: 0 },
			{ id: 'snowflake', name: 'Snowflake', group: 0 },
			{ id: 'serviceNow', name: 'ServiceNow OAuth2 API', group: 1 },
			{ id: 'nocoDb', name: 'NocoDB', group: 1 },
		];

		const result = filterByPrefix(grouped, 'no', (item) => item.name, {
			groupRank: (item) => item.group,
		});

		expect(result.map((item) => item.id)).toEqual([
			'notion',
			'lineNotify',
			'snowflake',
			'nocoDb',
			'serviceNow',
		]);
	});

	it('supports multiple text fields with priority for earlier fields', () => {
		const multiField = [
			{ id: 'sub', name: 'ServiceNow', project: 'Personal' },
			{ id: 'projectPrefix', name: 'Line Notify', project: 'Notion Team' },
			{ id: 'namePrefix', name: 'Notion Prod', project: 'Personal' },
			{ id: 'none', name: 'Slack', project: 'Personal' },
		];

		const result = filterByPrefix(multiField, 'no', (item) => [item.name, item.project]);

		expect(result.map((item) => item.id)).toEqual(['namePrefix', 'projectPrefix', 'sub']);
	});
});
