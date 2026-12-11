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
	files?: Array<Record<string, unknown>>;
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
		gym = await createAiGym();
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

	it('creates a spreadsheet with its sheets and lists it in Drive', async () => {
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
		const files = await api(
			'GET',
			`${DRIVE}?q=${encodeURIComponent("name contains 'bud' and mimeType = 'application/vnd.google-apps.spreadsheet'")}&fields=${encodeURIComponent('nextPageToken, files(id, name, webViewLink)')}`,
		);
		expect(bodyOf(files)).toEqual({
			files: [
				{
					id: spreadsheetId,
					name: 'Budget',
					webViewLink: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
				},
			],
		});
	});

	it('writes, appends, reads, updates and clears values', async () => {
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

		await api('POST', at('/values:batchUpdate'), {
			data: [{ range: 'Sheet1!B3', values: [[41]] }],
		});
		await api('POST', at(`/values/${encodeURIComponent('Sheet1!A2:B2')}:clear`), {});
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([
			['name', 'age', 'ok'],
			['', '', 'TRUE'],
			['Bob', '41', 'FALSE'],
		]);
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

	it('keeps the bounds of a sheet when its last row and its widest row go', async () => {
		const id = await create();
		const at = (path: string) => `${SHEETS}/${id}${path}`;
		const append = async (values: unknown[][]) =>
			bodyOf(await api('POST', at('/values/Sheet1!A:Z:append?valueInputOption=RAW'), { values }))
				.updates as { updatedRow: number };
		await append([['a', 'b', 'c', 'd'], ['e'], ['f', 'g']]);

		await api('POST', at(`/values/${encodeURIComponent('Sheet1!A3:Z3')}:clear`), {});
		expect((await append([['h']])).updatedRow).toBe(3);
		await api('POST', at(`/values/${encodeURIComponent('Sheet1!A1:Z1')}:clear`), {});
		await api('POST', at(':batchUpdate'), {
			requests: [
				{
					deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 0, endIndex: 1 } },
				},
			],
		});

		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([['e'], ['h']]);
		expect((await append([['i', 'j']])).updatedRow).toBe(3);
		expect(bodyOf(await api('GET', at('/values/Sheet1'))).values).toEqual([
			['e'],
			['h'],
			['i', 'j'],
		]);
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
		const refused = await api('POST', at(':batchUpdate'), {
			requests: [{ deleteSheet: { sheetId: 9 } }],
		});
		expect(refused?.statusCode).toBe(400);
		expect(bodyOf(refused).error?.message).toBe('no such sheet');
	});

	it('answers a missing sheet, a missing spreadsheet and a bad token as the reference Gym does', async () => {
		const id = await create();

		expect(bodyOf(await api('GET', `${SHEETS}/${id}/values/Nope!A1`)).error).toMatchObject({
			code: 400,
			message: 'Sheet with name Nope not found',
		});
		expect((await api('GET', `${SHEETS}/nope`))?.statusCode).toBe(404);
		const bad = await api('GET', `${SHEETS}/${id}`, undefined, 'Bearer ya29.bad');
		expect(bad?.statusCode).toBe(401);
		expect(bad?.headers['www-authenticate']).toContain('invalid_token');
		expect((await api('GET', 'https://sheets.googleapis.com/v4/other'))?.statusCode).toBe(501);
	});

	it('removes the Drive file and keeps the spreadsheet on a Drive delete, as the reference Gym does', async () => {
		const id = await create();

		expect((await api('DELETE', `${DRIVE}/${id}`))?.statusCode).toBe(204);

		expect(bodyOf(await api('GET', DRIVE)).files).toEqual([]);
		expect((await api('DELETE', `${DRIVE}/${id}`))?.statusCode).toBe(404);
		expect((await api('GET', `${SHEETS}/${id}`))?.statusCode).toBe(200);
	});

	it('refreshes an access token', async () => {
		const credential = await tenant.mintCredential(service);
		const refreshed = await call({
			method: 'POST',
			url: 'https://oauth2.googleapis.com/token',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(String(credential.refresh_token))}`,
		});

		const access = bodyOf(refreshed).access_token as string;
		expect(access).toMatch(/^ya29\./);
		expect((await api('GET', DRIVE, undefined, `Bearer ${access}`))?.statusCode).toBe(200);
	});
});

describe('Google services of one tenant', () => {
	it('share the spreadsheets and take the token of each other', async () => {
		const gym = await createAiGym();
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
