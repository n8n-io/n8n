import {
	createAiGym,
	type Gym,
	type GymResponse,
	type RequestHandler,
	type Tenant,
} from '../../../index';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';

interface Body {
	spreadsheetId: string;
	values?: unknown[][];
	error?: { code: number; message: string; status?: string };
	[key: string]: unknown;
}

const bodyOf = (reply: GymResponse | undefined) => reply?.body as Body;

describe.each(['google', 'google-sheets'])('Google Sheets through %s', (service) => {
	let gym: Gym;
	let tenant: Tenant;
	let call: RequestHandler;
	let token: string;

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['google-sheets'] });
		tenant = await gym.createTenant({ id: 'sheets' });
		({ token } = await tenant.mintCredential(service));
		call = tenant.requestHandler({ services: [service] });
	});

	afterEach(() => gym.close());

	const api = async (method: string, url: string, body?: unknown, auth = `Bearer ${token}`) =>
		await call({
			method,
			url,
			headers: { authorization: auth, 'content-type': 'application/json' },
			body,
		});

	async function create(title = 'Budget') {
		const reply = await api('POST', SHEETS, {
			properties: { title },
			sheets: [{ properties: { title: 'Sheet1' } }, { properties: { title: 'Other Tab' } }],
		});
		return bodyOf(reply).spreadsheetId;
	}

	it('mints an OAuth credential as the reference Gym does', async () => {
		const credential = await tenant.mintCredential(service);

		expect(credential).toMatchObject({
			service,
			email: 'person@acme.test',
			client_id: expect.stringMatching(/\.apps\.googleusercontent\.com$/),
			client_secret: expect.stringMatching(/^GOCSPX-/),
			access_token: credential.token,
			refresh_token: expect.stringMatching(/^1\/\/0g/),
			token_type: 'Bearer',
			expires_in: 3599,
		});
		expect(credential.token).toMatch(/^ya29\.g/);
	});

	it('creates a spreadsheet with its sheets', async () => {
		const reply = await api('POST', SHEETS, {
			properties: { title: 'Budget' },
			sheets: [{ properties: { title: 'Sheet1' } }, { properties: { title: 'Other Tab' } }],
		});

		expect(reply?.headers['content-type']).toBe('application/json; charset=UTF-8');
		const { spreadsheetId } = bodyOf(reply);
		expect(bodyOf(reply)).toEqual({
			spreadsheetId: expect.stringMatching(/^1[0-9A-Za-z]{32}$/),
			spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
			properties: { title: 'Budget', locale: 'en_US', timeZone: 'Etc/UTC' },
			sheets: [
				expect.objectContaining({
					properties: expect.objectContaining({ sheetId: 0, title: 'Sheet1' }),
				}),
				expect.objectContaining({ properties: expect.objectContaining({ sheetId: 1, index: 1 }) }),
			],
		});
		expect(bodyOf(await api('GET', `${SHEETS}/${spreadsheetId}`)).properties).toMatchObject({
			title: 'Budget',
		});
	});

	it('writes, appends, reads and clears values', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;

		await api('PUT', at(`/values/${encodeURIComponent('Sheet1!1:1')}?valueInputOption=RAW`), {
			values: [['name', 'age', 'ok']],
		});
		const appended = await api(
			'POST',
			at(`/values/${encodeURIComponent('Sheet1!A:C')}:append?valueInputOption=RAW`),
			{
				values: [
					['Ann', 31, true],
					['Bob', 40, false],
				],
			},
		);
		expect(bodyOf(appended)).toMatchObject({
			tableRange: 'Sheet1!A:C',
			updates: { updatedRange: 'Sheet1!A2', updatedRows: 2, updatedCells: 6, updatedRow: 3 },
		});

		const unformatted = await api(
			'GET',
			at('/values/Sheet1!A:Z?valueRenderOption=UNFORMATTED_VALUE'),
		);
		expect(bodyOf(unformatted)).toEqual({
			range: 'Sheet1!A:Z',
			majorDimension: 'ROWS',
			values: [
				['name', 'age', 'ok'],
				['Ann', 31, true],
				['Bob', 40, false],
			],
		});
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values?.[1]).toEqual([
			'Ann',
			'31',
			'TRUE',
		]);
		expect(
			bodyOf(await api('GET', at('/values/Sheet1!A1:B3?majorDimension=COLUMNS'))).values,
		).toEqual([
			['name', 'Ann', 'Bob'],
			['age', '31', '40'],
		]);

		await api('PUT', at(`/values/${encodeURIComponent('Sheet1!A2:B2')}`), { values: [['', null]] });
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([
			['name', 'age', 'ok'],
			['', '', 'TRUE'],
			['Bob', '40', 'FALSE'],
		]);
	});

	it('writes values given by columns', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;

		await api('PUT', at('/values/Sheet1!A1'), {
			majorDimension: 'COLUMNS',
			values: [
				['name', 'Ann'],
				['age', 31],
			],
		});
		await api('POST', at('/values/Sheet1!A:B:append'), {
			majorDimension: 'COLUMNS',
			values: [['Bob'], [40]],
		});

		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([
			['name', 'age'],
			['Ann', '31'],
			['Bob', '40'],
		]);
	});

	it('reads a quoted sheet name', async () => {
		const id = await create();
		await api('PUT', `${SHEETS}/${id}/values/${encodeURIComponent("'Other Tab'!B2")}`, {
			values: [['x']],
		});

		const read = await api(
			'GET',
			`${SHEETS}/${id}/values/${encodeURIComponent("'Other Tab'!A1:B2")}`,
		);

		expect(bodyOf(read)).toEqual({
			range: "'Other Tab'!A1:B2",
			majorDimension: 'ROWS',
			values: [[], ['', 'x']],
		});
	});

	it('refuses a cell over the limit and changes nothing', async () => {
		const id = await create();

		const refused = await api('PUT', `${SHEETS}/${id}/values/Sheet1!A1`, {
			values: [['ok', 'x'.repeat(4081)]],
		});
		const refusedObject = await api('PUT', `${SHEETS}/${id}/values/Sheet1!A1`, {
			values: [['ok', { k: 'x'.repeat(4080) }]],
		});

		expect(refused?.statusCode).toBe(400);
		expect(refusedObject?.statusCode).toBe(400);
		expect(bodyOf(await api('GET', `${SHEETS}/${id}/values/Sheet1`)).values).toBeUndefined();
	});

	it('opens an empty spreadsheet for the ID of a real one, and still refuses a made-up ID', async () => {
		const real = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

		const appended = await api(
			'POST',
			`${SHEETS}/${real}/values/Sheet1!A:B:append?valueInputOption=RAW`,
			{
				values: [
					['item', 'cost'],
					['Chairs', 300],
				],
			},
		);
		const read = await api('GET', `${SHEETS}/${real}/values/Sheet1`);
		const made = await api('GET', `${SHEETS}/nope`);

		expect(appended?.statusCode).toBe(200);
		expect(bodyOf(read).values).toEqual([
			['item', 'cost'],
			['Chairs', '300'],
		]);
		expect(made?.statusCode).toBe(404);
	});

	it('opens no stand-in for a route that it does not serve', async () => {
		const real = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

		expect((await api('PUT', `${SHEETS}/${real}`, {}))?.statusCode).toBe(404);
		expect((await api('POST', `${SHEETS}/${real}/values/A1:nope`, {}))?.statusCode).toBe(404);

		expect(await tenant.state('google-sheets')).toMatchObject({ spreadsheets: [] });
	});

	it('keeps the bounds of a sheet when its last row and its widest row go', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;
		const append = async (values: unknown[][]) =>
			bodyOf(await api('POST', at('/values/Sheet1!A:Z:append?valueInputOption=RAW'), { values }))
				.updates as { updatedRow: number };
		await append([['a', 'b', 'c', 'd'], ['e'], ['f', 'g']]);

		const empty = async (row: number) =>
			await api('PUT', at(`/values/Sheet1!A${row}`), { values: [['', '', '', '']] });

		await empty(3);
		expect((await append([['h']])).updatedRow).toBe(3);
		await empty(1);

		const sheet = bodyOf(await api('GET', at(''))).sheets as Array<{
			properties: { gridProperties: { columnCount: number } };
		}>;
		expect(bodyOf(await api('GET', at('/values/Sheet1!A2:Z3'))).values).toEqual([['e'], ['h']]);
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).range).toBe('Sheet1');
		expect(sheet[0].properties.gridProperties.columnCount).toBe(26);
		expect((await append([['i', 'j']])).updatedRow).toBe(4);
	});

	it('refuses two sheets with one title in a new spreadsheet', async () => {
		const sheet = { properties: { title: 'Data' } };

		const refused = await api('POST', SHEETS, { sheets: [sheet, sheet] });

		expect(refused?.statusCode).toBe(400);
		expect(bodyOf(refused).error?.message).toContain('"Data" already exists');
	});

	it('reads a sheet whose title holds an exclamation mark', async () => {
		const created = await api('POST', SHEETS, { sheets: [{ properties: { title: 'Hi!' } }] });
		const at = `${SHEETS}/${bodyOf(created).spreadsheetId}/values/${encodeURIComponent("'Hi!'!A1")}`;

		const written = await api('PUT', at, { values: [['x']] });

		expect(bodyOf(written).updatedRange).toBe("'Hi!'!A1");
		expect(bodyOf(await api('GET', at)).values).toEqual([['x']]);
	});

	it('reads a sheet whose title is longer than 64 characters', async () => {
		const title = 'T'.repeat(90);
		const created = await api('POST', SHEETS, { sheets: [{ properties: { title } }] });
		const at = `${SHEETS}/${bodyOf(created).spreadsheetId}/values/${encodeURIComponent(`'${title}'!A1`)}`;

		await api('PUT', at, { values: [['x']] });

		expect(bodyOf(await api('GET', at)).values).toEqual([['x']]);
	});

	it('refuses a range that does not parse', async () => {
		const id = await create();

		for (const range of ['Sheet1!foo bar', 'Sheet1!A1:B2x', `Sheet1!${'A'.repeat(400)}1`]) {
			const reply = await api('GET', `${SHEETS}/${id}/values/${encodeURIComponent(range)}`);
			expect(reply?.statusCode).toBe(400);
			expect(bodyOf(reply).error?.message).toBe(`Unable to parse range: ${range}`);
		}
	});

	it('narrows the bounds of a sheet when its widest row gets shorter', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;
		await api('PUT', at('/values/Sheet1!A1'), {
			values: [
				['a', 'b', 'c', 'd'],
				['e', 'f'],
			],
		});

		await api('PUT', at('/values/Sheet1!A1'), { values: [['a', '', '', '']] });

		expect(bodyOf(await api('GET', at('/values/Sheet1?majorDimension=COLUMNS'))).values).toEqual([
			['a', 'e'],
			['', 'f'],
		]);
	});

	it('answers a missing sheet, a missing spreadsheet and a bad token as the reference Gym does', async () => {
		const id = await create();

		expect(bodyOf(await api('GET', `${SHEETS}/${id}/values/Nope!A1`)).error).toMatchObject({
			code: 400,
			message: 'Sheet with name Nope not found',
		});
		expect((await api('GET', `${SHEETS}/nope`))?.statusCode).toBe(404);
		const missing = await api('GET', `${SHEETS}/${id}`, undefined, '');
		expect(missing?.statusCode).toBe(401);
		const bad = await api('GET', `${SHEETS}/${id}`, undefined, 'Bearer ya29.bad');
		expect(bad?.statusCode).toBe(401);
		expect(bad?.headers['www-authenticate']).toContain('invalid_token');
		expect((await api('GET', 'https://sheets.googleapis.com/v4/other'))?.statusCode).toBe(501);
	});

	it('updates, clears and batch-reads values', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;
		await api('PUT', at('/values/Sheet1!A1?valueInputOption=RAW'), {
			values: [
				['a', 1],
				['b', 2],
				['c', 3],
			],
		});

		await api('POST', at('/values:batchUpdate'), {
			data: [{ range: 'Sheet1!B2', values: [[20]] }],
		});
		await api('POST', at(`/values/${encodeURIComponent('Sheet1!A1:B1')}:clear`), {});
		await api('POST', at('/values:batchClear'), { ranges: ['Sheet1!A3'] });
		const read = await api(
			'GET',
			at(`/values:batchGet?ranges=${encodeURIComponent('Sheet1!A1:B3')}&ranges=Sheet1!B2`),
		);

		expect(bodyOf(read).valueRanges).toEqual([
			{ range: 'Sheet1!A1:B3', majorDimension: 'ROWS', values: [[], ['b', '20'], ['', '3']] },
			{ range: 'Sheet1!B2', majorDimension: 'ROWS', values: [['20']] },
		]);
	});

	it('batch-reads a sheet whose name holds a comma', async () => {
		const created = await api('POST', SHEETS, { sheets: [{ properties: { title: 'A,B' } }] });
		const id = bodyOf(created).spreadsheetId;
		await api('PUT', `${SHEETS}/${id}/values/${encodeURIComponent("'A,B'!A1")}`, {
			values: [['x']],
		});

		const read = await api(
			'GET',
			`${SHEETS}/${id}/values:batchGet?ranges=${encodeURIComponent("'A,B'!A1,'A,B'!A2")}`,
		);

		expect(bodyOf(read).valueRanges).toEqual([
			{ range: "'A,B'!A1", majorDimension: 'ROWS', values: [['x']] },
			{ range: "'A,B'!A2", majorDimension: 'ROWS' },
		]);
	});

	it('answers 404 to a batchUpdate on one range, which Sheets does not have', async () => {
		const id = await create();

		const reply = await api('POST', `${SHEETS}/${id}/values/Sheet1!A1:batchUpdate`, {
			data: [{ range: 'Sheet1!A1', values: [['x']] }],
		});

		expect(reply?.statusCode).toBe(404);
		expect(bodyOf(await api('GET', `${SHEETS}/${id}/values/Sheet1`)).values).toBeUndefined();
	});

	it('gives a sheet added after a delete an index that no other sheet has', async () => {
		const id = await create();

		const added = await api('POST', `${SHEETS}/${id}:batchUpdate`, {
			requests: [
				{ addSheet: { properties: { title: 'Third' } } },
				{ deleteSheet: { sheetId: 1 } },
				{ addSheet: { properties: { title: 'Fourth' } } },
			],
		});

		expect(bodyOf(added).replies).toEqual([
			{ addSheet: { properties: { sheetId: 2, title: 'Third', index: 2 } } },
			{},
			{ addSheet: { properties: { sheetId: 3, title: 'Fourth', index: 3 } } },
		]);
	});

	it('records a change for each spreadsheets.batchUpdate that changes the spreadsheet', async () => {
		const id = await create();
		const updates = async () =>
			(await tenant.events()).events.filter((event) => event.type === 'spreadsheet.updated');

		await api('POST', `${SHEETS}/${id}:batchUpdate`, { requests: [] });
		expect(await updates()).toHaveLength(0);
		await api('POST', `${SHEETS}/${id}:batchUpdate`, {
			requests: [{ addSheet: { properties: {} } }, { deleteSheet: { sheetId: 9 } }],
		});

		expect(await updates()).toEqual([
			expect.objectContaining({ entity: { type: 'spreadsheet', id } }),
		]);
	});

	it('names the unknown sheet in a values:batchClear error', async () => {
		const id = await create();

		const refused = await api('POST', `${SHEETS}/${id}/values:batchClear`, {
			ranges: ['Nope!A1'],
		});

		expect(refused?.statusCode).toBe(400);
		expect(bodyOf(refused).error?.message).toBe('Sheet with name Nope not found');
	});

	it('counts only the rows that get a cell in values:batchUpdate', async () => {
		const id = await create();

		const updated = await api('POST', `${SHEETS}/${id}/values:batchUpdate`, {
			data: [{ range: 'Sheet1!A1', values: [[null], ['x']] }],
		});

		expect(bodyOf(updated)).toMatchObject({ totalUpdatedRows: 1, totalUpdatedCells: 1 });
	});

	it('adds, renames and deletes sheets, and deletes rows', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;
		await api('PUT', at('/values/Sheet1!A1?valueInputOption=RAW'), {
			values: [['a'], ['b'], ['c']],
		});

		const added = await api('POST', at(':batchUpdate'), {
			requests: [{ addSheet: { properties: {} } }, { deleteSheet: { sheetId: 1 } }],
		});
		expect(bodyOf(added).replies).toEqual([
			{ addSheet: { properties: { sheetId: 2, title: 'Sheet3', index: 2 } } },
			{},
		]);
		await api('POST', at(':batchUpdate'), {
			requests: [
				{
					deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 0, endIndex: 1 } },
				},
			],
		});
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([['b'], ['c']]);
		expect((await api('PUT', at('/values/Sheet1!A3'), { values: [['d']] }))?.statusCode).toBe(200);
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([['b'], ['c'], ['d']]);
		const refused = await api('POST', at(':batchUpdate'), {
			requests: [{ deleteSheet: { sheetId: 9 } }],
		});
		expect(refused?.statusCode).toBe(400);
		expect(bodyOf(refused).error?.message).toBe('no such sheet');
	});

	it('lists spreadsheets in Drive by name, with the fields asked for', async () => {
		const id = await create();

		const files = await api(
			'GET',
			`${DRIVE}?q=${encodeURIComponent("name contains 'bud' and mimeType = 'application/vnd.google-apps.spreadsheet'")}&fields=${encodeURIComponent('nextPageToken, files(id, name, webViewLink)')}`,
		);

		expect(bodyOf(files)).toEqual({
			files: [
				{ id, name: 'Budget', webViewLink: `https://docs.google.com/spreadsheets/d/${id}/edit` },
			],
		});
	});

	it('finds a spreadsheet by a name that holds " and "', async () => {
		const id = await create('Profit and loss');
		await create('Other');

		const files = await api(
			'GET',
			`${DRIVE}?q=${encodeURIComponent("name = 'Profit and loss' and trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet'")}&fields=${encodeURIComponent('files(id)')}`,
		);

		expect(bodyOf(files)).toEqual({ files: [{ id }] });
	});

	it('removes the Drive file and keeps the spreadsheet on a Drive delete, as the reference Gym does', async () => {
		const id = await create();

		expect((await api('DELETE', `${DRIVE}/${id}`))?.statusCode).toBe(204);
		const { events } = await tenant.events();
		expect(events.find((event) => event.request?.method === 'DELETE')?.type).toBe(
			'google.request',
		);

		expect(bodyOf(await api('GET', DRIVE)).files).toEqual([]);
		expect((await api('DELETE', `${DRIVE}/${id}`))?.statusCode).toBe(404);
		expect((await api('GET', `${SHEETS}/${id}`))?.statusCode).toBe(200);
	});

	it('refreshes an access token, and refuses an unknown refresh token', async () => {
		const credential = await tenant.mintCredential(service);
		const refresh = async (token: string) =>
			await call({
				method: 'POST',
				url: 'https://oauth2.googleapis.com/token',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(token)}`,
			});

		const access = bodyOf(await refresh(String(credential.refresh_token))).access_token as string;

		expect(access).toMatch(/^ya29\./);
		expect((await api('GET', DRIVE, undefined, `Bearer ${access}`))?.statusCode).toBe(200);
		expect(bodyOf(await refresh('1//0nope'))).toMatchObject({ error: 'invalid_grant' });
	});
});

describe('A full tenant', () => {
	it('keeps no part of a spreadsheet that does not fit', async () => {
		const gym = await createAiGym({
			enabledProviders: ['google-sheets'],
			limits: { maxRecordsPerTenant: 2 },
		});
		const tenant = await gym.createTenant({ id: 'full' });
		const { token } = await tenant.mintCredential('google-sheets');

		const reply = await tenant.requestHandler({ services: ['google-sheets'] })({
			method: 'POST',
			url: SHEETS,
			headers: { authorization: `Bearer ${token}` },
			body: { properties: { title: 'Big' } },
		});

		expect(reply?.statusCode).toBe(507);
		expect(await tenant.state('google-sheets')).toMatchObject({ spreadsheets: [] });
		gym.close();
	});
});

describe('Google services of one tenant', () => {
	it('share the spreadsheets and take the token of each other', async () => {
		const gym = await createAiGym({ enabledProviders: ['google-sheets'] });
		const tenant = await gym.createTenant({ id: 'shared' });
		const sheetsToken = (await tenant.mintCredential('google-sheets')).token;
		const created = await tenant.requestHandler({ services: ['google-sheets'] })({
			method: 'POST',
			url: SHEETS,
			headers: { authorization: `Bearer ${sheetsToken}` },
			body: { properties: { title: 'Shared' } },
		});

		const read = await tenant.requestHandler({ services: ['google'] })({
			method: 'GET',
			url: `${SHEETS}/${bodyOf(created).spreadsheetId}`,
			headers: { authorization: `Bearer ${sheetsToken}` },
		});

		expect(bodyOf(read).properties).toMatchObject({ title: 'Shared' });
		const gmail = await tenant.requestHandler({ services: ['google'] })({
			method: 'GET',
			url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages',
			headers: { authorization: `Bearer ${sheetsToken}` },
		});
		expect(gmail?.statusCode).toBe(501);
		gym.close();
	});
});
