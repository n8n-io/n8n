import { accountNotes, accountNotesForJudge, repoint } from '../build-space';

describe('accountNotes', () => {
	it('lists the named things that have an id, with their tabs, and no records', () => {
		const worlds = {
			slack: {
				persona: { ref: 'person:me', name: 'Mia Ops', email: 'mia@acme.test' },
				entities: [
					{ ref: 'channel:uploads', kind: 'channel', name: 'uploads' },
					{ ref: 'msg:1', kind: 'chat_message', channel: 'channel:uploads', text: 'hi' },
				],
			},
			'google-sheets': {
				entities: [
					{
						ref: 'table:orders',
						kind: 'table',
						title: 'Orders',
						sheet: 'Sheet1',
						columns: ['id', 'total'],
					},
				],
				native: {
					google_sheets: {
						spreadsheets: [
							{
								ref: 'spreadsheet:stock',
								title: 'Stock',
								sheets: [
									{
										title: 'Items',
										rows: [
											['sku', 'qty'],
											['A-1', 20],
										],
									},
									{ title: 'Sales' },
								],
							},
						],
					},
				},
			},
			notion: { native: { notion: { databases: [{ ref: 'db:log', title: 'Outreach Log' }] } } },
		};
		const refs = {
			slack: { 'channel:uploads': 'channel:C01UPLOADS', 'msg:1': '1700000000.000100' },
			'google-sheets': { 'table:orders': '1OrDeRs', 'spreadsheet:stock': '1AbCdEf' },
			notion: { 'db:log': 'db-1', 'db:log#data_source': 'ds-1' },
		};

		expect(accountNotes(worlds, refs)).toBe(
			[
				'slack (signed in as Mia Ops, mia@acme.test):',
				'- channel "uploads" (id C01UPLOADS)',
				'google-sheets:',
				'- table "Orders" (id 1OrDeRs); sheets: Sheet1 (columns: id, total)',
				'- spreadsheet "Stock" (id 1AbCdEf); sheets: Items (columns: sku, qty), Sales',
				'notion:',
				// The node asks for the data source id, not the database id.
				'- db "Outreach Log" (id db-1; data source id ds-1)',
			].join('\n'),
		);
	});
});

describe('repoint', () => {
	it('replaces the ids of the build tenant by the ids the same refs have in another one', () => {
		const parameters = {
			channelId: { __rl: true, mode: 'id', value: 'C01BUILD01' },
			url: 'https://docs.google.com/spreadsheets/d/1BuildSheetId/edit',
			other: 'C01BUILD012',
			row: '12',
		};

		repoint(
			parameters,
			{
				slack: { 'channel:uploads': 'channel:C01BUILD01' },
				'google-sheets': { 'spreadsheet:stock': '1BuildSheetId', 'row:1': '12' },
			},
			{
				slack: { 'channel:uploads': 'channel:C09RUN0001' },
				'google-sheets': { 'spreadsheet:stock': '1RunSheetId', 'row:1': '99' },
			},
		);

		expect(parameters).toEqual({
			channelId: { __rl: true, mode: 'id', value: 'C09RUN0001' },
			url: 'https://docs.google.com/spreadsheets/d/1RunSheetId/edit',
			// Whole ids only, and never a short number.
			other: 'C01BUILD012',
			row: '12',
		});
	});

	it("keeps a person's id on one service apart from the same person's id on another", () => {
		const parameters = { sendTo: 'mia@acme.test', mention: '<@U01BUILD001>' };

		repoint(
			parameters,
			{ gmail: { 'person:me': 'mia@acme.test' }, slack: { 'person:me': 'U01BUILD001' } },
			{ gmail: { 'person:me': 'mia@acme.test' }, slack: { 'person:me': 'U09RUN00001' } },
		);

		expect(parameters).toEqual({ sendTo: 'mia@acme.test', mention: '<@U09RUN00001>' });
	});
});

describe('accountNotesForJudge', () => {
	it('gives the judge each record with its id, and nothing for a build with no accounts', () => {
		const section = accountNotesForJudge('slack:\n- channel "acil-haberler" (id C01CHN00003)');

		expect(section).toContain('the id of a record in place of its name');
		expect(section).toContain('- channel "acil-haberler" (id C01CHN00003)');
		expect(accountNotesForJudge(undefined)).toBeUndefined();
		expect(accountNotesForJudge('  ')).toBeUndefined();
	});
});
