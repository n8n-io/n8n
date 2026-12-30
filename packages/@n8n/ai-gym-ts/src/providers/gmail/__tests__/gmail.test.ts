import {
	createAiGym,
	type CredentialResult,
	type Gym,
	type GymResponse,
	type RequestHandler,
	type Tenant,
} from '../../../index';

const API = 'https://www.googleapis.com/gmail/v1/users/me';
const TOKEN = 'https://oauth2.googleapis.com/token';

type Body = Record<string, unknown> & {
	id: string;
	threadId: string;
	labelIds: string[];
	messages?: Array<Record<string, unknown>>;
	error?: { code: number; message: string; errors: Array<{ reason: string }> };
};

const bodyOf = (reply: GymResponse | undefined) => reply?.body as Body;
const raw = (lines: string[]) => Buffer.from(lines.join('\r\n')).toString('base64url');

const toMe = (subject: string, text = 'Hello there') =>
	raw([
		'To: <person@gmail.test>',
		`Subject: ${subject}`,
		'From: Ops <person@gmail.test>',
		'',
		text,
	]);
const toBob = (subject: string) =>
	raw([
		'To: Bob <bob@example.test>',
		`Subject: ${subject}`,
		'Content-Type: text/html',
		'',
		'<p>Hi</p>',
	]);

describe('Gmail', () => {
	let gym: Gym;
	let tenant: Tenant;
	let call: RequestHandler;
	let credential: CredentialResult;

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['gmail'] });
		tenant = await gym.createTenant({ id: 'gmail' });
		credential = await tenant.mintCredential('gmail');
		call = tenant.requestHandler({ services: ['gmail'] });
	});

	afterEach(() => gym.close());

	const api = async (
		method: string,
		url: string,
		body?: unknown,
		auth = `Bearer ${credential.token}`,
	) =>
		await call({
			method,
			url,
			headers: { authorization: auth, 'content-type': 'application/json' },
			body,
		});

	const sendMail = async (mail: string) =>
		bodyOf(await api('POST', `${API}/messages/send`, { raw: mail }));

	const refresh = async (fields: Record<string, string>) =>
		await call({
			method: 'POST',
			url: TOKEN,
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				grant_type: 'refresh_token',
				refresh_token: String(credential.refresh_token),
				client_id: String(credential.client_id),
				client_secret: String(credential.client_secret),
				...fields,
			}).toString(),
		});

	it('mints an OAuth credential with an access token and a refresh token', () => {
		expect(credential).toMatchObject({
			service: 'gmail',
			email: 'person@gmail.test',
			access_token: credential.token,
			refresh_token: expect.stringMatching(/^1\/\/0gm_/),
			client_id: expect.stringMatching(/^\d{12}-[0-9a-z]{16}\.apps\.googleusercontent\.com$/),
			client_secret: expect.stringMatching(/^GOCSPX-/),
			token_uri: 'https://oauth2.googleapis.com/token',
		});
		expect(credential.token).toMatch(/^ya29\.a0/);
	});

	it('refreshes the access token, and the new token reads the mailbox', async () => {
		const reply = await refresh({});
		expect(reply?.statusCode).toBe(200);
		expect(reply?.headers['cache-control']).toContain('no-store');
		expect(bodyOf(reply)).toMatchObject({ expires_in: 3599, scope: 'https://mail.google.com/' });
		const access = `Bearer ${String(bodyOf(reply).access_token)}`;
		expect((await api('GET', `${API}/profile`, undefined, access))?.statusCode).toBe(200);
	});

	it.each([
		[{ client_secret: 'nope' }, 401, 'invalid_client'],
		[{ grant_type: 'authorization_code' }, 400, 'unsupported_grant_type'],
		[{ refresh_token: '' }, 400, 'invalid_grant'],
		[{ refresh_token: '1//0other' }, 400, 'invalid_grant'],
	])('refuses the refresh %o with %i', async (fields, status, error) => {
		const reply = await refresh(fields);
		expect(reply?.statusCode).toBe(status);
		expect(bodyOf(reply).error).toBe(error);
	});

	it('refuses a request without a token, with a token it did not mint, or of another user', async () => {
		const none = await api('GET', `${API}/messages`, undefined, '');
		expect(none?.statusCode).toBe(401);
		expect(none?.headers['www-authenticate']).toContain('invalid_token');
		expect(bodyOf(none).error?.message).toMatch(/^Request is missing/);
		const bad = await api('GET', `${API}/messages`, undefined, 'Bearer ya29.x');
		expect(bodyOf(bad).error?.message).toMatch(/^Request had invalid/);
		const other = await api('GET', 'https://www.googleapis.com/gmail/v1/users/eve@x.test/labels');
		expect(other?.statusCode).toBe(403);
		const byQuery = await api(
			'GET',
			`${API}/labels?access_token=${credential.token}`,
			undefined,
			'',
		);
		expect(byQuery?.statusCode).toBe(200);
	});

	it('sends an email to another address into SENT, and one to itself into the inbox too', async () => {
		const sent = await sendMail(toBob('Out'));
		expect(sent).toEqual({
			id: '0faedbc3ceb07f962bf66233f3005b8e',
			threadId: sent.id,
			labelIds: ['SENT'],
		});
		const self = await sendMail(toMe('In'));
		expect(self.labelIds).toEqual(['SENT', 'INBOX', 'UNREAD', 'CATEGORY_PERSONAL']);
		expect(bodyOf(await api('GET', `${API}/profile`))).toEqual({
			emailAddress: 'person@gmail.test',
			messagesTotal: 2,
			threadsTotal: 2,
			historyId: '1002',
		});
	});

	it('reads a sent email back in each format the node asks for', async () => {
		const { id } = await sendMail(toMe('Report', 'The   report\r\nis ready'));
		const query = 'format=metadata&metadataHeaders=subject&metadataHeaders=From';
		expect(bodyOf(await api('GET', `${API}/messages/${id}?${query}`))).toMatchObject({
			snippet: 'The report is ready',
			historyId: '1001',
			internalDate: expect.stringMatching(/^\d+$/),
			payload: {
				mimeType: 'text/plain',
				headers: [
					{ name: 'Subject', value: 'Report' },
					{ name: 'From', value: 'Ops <person@gmail.test>' },
				],
				body: { size: 0 },
			},
		});
		const full = bodyOf(await api('GET', `${API}/messages/${id}`));
		const payload = full.payload as { headers: Array<{ name: string }>; body: { data: string } };
		const names = payload.headers.map((header) => header.name);
		expect(names).toEqual(['To', 'Subject', 'From', 'Message-ID', 'Date']);
		expect(Buffer.from(payload.body.data, 'base64url').toString()).toBe('The   report\r\nis ready');
		const rawReply = bodyOf(await api('GET', `${API}/messages/${id}?format=raw`));
		expect(Buffer.from(String(rawReply.raw), 'base64url').toString()).toContain(
			'Subject: Report\r\n',
		);
		expect(bodyOf(await api('GET', `${API}/messages/${id}?format=minimal`))).toEqual({
			id,
			threadId: id,
			labelIds: ['SENT', 'INBOX', 'UNREAD', 'CATEGORY_PERSONAL'],
			historyId: '1001',
		});
	});

	it('gives the parts of a multipart email, without the file in the snippet', async () => {
		const { id } = await sendMail(
			raw([
				'To: bob@example.test',
				'Content-Type: multipart/mixed; boundary=b1',
				'',
				'--b1',
				'Content-Type: text/plain',
				'',
				'See the file',
				'--b1',
				'Content-Type: text/csv; name="a.csv"',
				'Content-Transfer-Encoding: base64',
				'',
				Buffer.from('a,b').toString('base64'),
				'--b1--',
			]),
		);
		const reply = bodyOf(await api('GET', `${API}/messages/${id}`));
		expect(reply.snippet).toBe('See the file');
		expect((reply.payload as { parts: unknown[] }).parts).toEqual([
			{
				partId: '1',
				mimeType: 'text/plain',
				filename: '',
				body: { size: 12, data: 'U2VlIHRoZSBmaWxl' },
			},
			{ partId: '2', mimeType: 'text/csv', filename: 'a.csv', body: { size: 3, data: 'YSxi' } },
		]);
	});

	it('lists messages newest first, in pages and by label', async () => {
		const first = await sendMail(toMe('Invoice 42'));
		const second = await sendMail(toBob('Weekly update'));
		expect(bodyOf(await api('GET', `${API}/messages?maxResults=1`))).toEqual({
			resultSizeEstimate: 2,
			messages: [{ id: second.id, threadId: second.id }],
			nextPageToken: 'p1',
		});
		const next = bodyOf(await api('GET', `${API}/messages?maxResults=1&pageToken=p1`));
		expect(next.messages).toEqual([{ id: first.id, threadId: first.id }]);
		const inbox = bodyOf(await api('GET', `${API}/messages?labelIds=INBOX&labelIds=UNREAD`));
		expect(inbox).toEqual({
			resultSizeEstimate: 1,
			messages: [{ id: first.id, threadId: first.id }],
		});
	});

	it('refuses a bad page, and answers 501 for a search', async () => {
		expect((await api('GET', `${API}/messages?maxResults=-1`))?.statusCode).toBe(400);
		expect((await api('GET', `${API}/messages?pageToken=abc`))?.statusCode).toBe(400);
		const search = await api('GET', `${API}/messages?q=is%3Aunread`);
		expect(search?.statusCode).toBe(501);
		expect(JSON.stringify(search?.body)).toContain('does not support search (q)');
	});

	it('creates labels and refuses a duplicate name in another case', async () => {
		const created = await api('POST', `${API}/labels`, {
			name: 'Reports',
			labelListVisibility: 'labelHide',
		});
		expect(bodyOf(created)).toEqual({
			id: 'Label_yqKKQRhV',
			name: 'Reports',
			type: 'user',
			labelListVisibility: 'labelHide',
			messageListVisibility: 'show',
		});
		expect((await api('POST', `${API}/labels`, { name: ' reports ' }))?.statusCode).toBe(409);
		expect((await api('POST', `${API}/labels`, { name: '' }))?.statusCode).toBe(400);
		expect((await api('POST', `${API}/labels`, '{"name":'))?.statusCode).toBe(400);
		const labels = bodyOf(await api('GET', `${API}/labels`)).labels as Array<{ id: string }>;
		expect(labels).toHaveLength(15);
		expect(labels.at(-1)?.id).toBe('Label_yqKKQRhV');
	});

	it('changes the labels of a message, and adds a history ID for each label', async () => {
		await api('POST', `${API}/labels`, { name: 'Reports' });
		const { id } = await sendMail(toMe('Tagged'));
		const modified = await api('POST', `${API}/messages/${id}/modify`, {
			addLabelIds: ['Label_yqKKQRhV', 'STARRED', 'INBOX'],
			removeLabelIds: ['UNREAD'],
		});
		const labels = ['SENT', 'INBOX', 'CATEGORY_PERSONAL', 'Label_yqKKQRhV', 'STARRED'];
		expect(bodyOf(modified).labelIds).toEqual(labels);
		expect(bodyOf(await api('GET', `${API}/profile`)).historyId).toBe('1005');
	});

	it('refuses a label change with an unknown label, a bad body or a bad message', async () => {
		const { id } = await sendMail(toMe('X'));
		const unknown = await api('POST', `${API}/messages/${id}/modify`, {
			removeLabelIds: ['Label_nope'],
		});
		expect(bodyOf(unknown).error).toMatchObject({
			code: 400,
			message: 'Invalid label: Label_nope',
		});
		expect((await api('POST', `${API}/messages/${id}/modify`, '{"a":'))?.statusCode).toBe(400);
		expect((await api('POST', `${API}/messages/ffff/modify`, {}))?.statusCode).toBe(404);
		expect((await api('POST', `${API}/messages/NOPE/modify`, {}))?.statusCode).toBe(400);
		expect(bodyOf(await api('GET', `${API}/messages/${id}?format=minimal`)).labelIds).toContain(
			'UNREAD',
		);
	});

	it('reads a thread with its messages', async () => {
		const { id, threadId } = await sendMail(toMe('Thread'));
		expect(bodyOf(await api('GET', `${API}/threads/${threadId}?format=minimal`))).toEqual({
			id: threadId,
			historyId: '1001',
			messages: [
				{
					id,
					threadId,
					labelIds: ['SENT', 'INBOX', 'UNREAD', 'CATEGORY_PERSONAL'],
					historyId: '1001',
				},
			],
		});
		expect((await api('GET', `${API}/threads/abcdef`))?.statusCode).toBe(404);
		expect((await api('GET', `${API}/threads/xyz`))?.statusCode).toBe(400);
	});

	it('adds a reply with the threadId of a thread to that thread', async () => {
		const first = await sendMail(toMe('Question'));
		const answer = await api('POST', `${API}/messages/send`, {
			raw: toBob('Re: Question'),
			threadId: first.threadId,
		});
		expect(bodyOf(answer).threadId).toBe(first.threadId);
		const thread = bodyOf(await api('GET', `${API}/threads/${first.threadId}?format=minimal`));
		expect(thread.historyId).toBe('1002');
		expect(thread.messages?.map((message) => message.id)).toEqual([first.id, bodyOf(answer).id]);
		const other = await api('POST', `${API}/messages/send`, { raw: toBob('X'), threadId: 'abc' });
		expect(bodyOf(other).threadId).toBe(bodyOf(other).id);
		expect(bodyOf(await api('GET', `${API}/profile`))).toMatchObject({
			messagesTotal: 3,
			threadsTotal: 2,
		});
	});

	it('leaves a shared Google host to Sheets for a handler with no selected services', async () => {
		const all = await createAiGym();
		try {
			const shared = await all.createTenant({ id: 'shared' });
			const { token } = await shared.mintCredential('google-sheets');
			const reply = await shared.requestHandler()({
				method: 'GET',
				url: 'https://www.googleapis.com/drive/v3/files',
				headers: { authorization: `Bearer ${token}` },
			});
			expect(reply?.statusCode).toBe(200);
		} finally {
			all.close();
		}
	});

	it('refuses a send without a message, and a message over the limit of the gym', async () => {
		expect(bodyOf(await api('POST', `${API}/messages/send`, {})).error?.errors[0].reason).toBe(
			'invalidArgument',
		);
		expect((await api('POST', `${API}/messages/send`, '{"raw":'))?.statusCode).toBe(400);
		const big = await api('POST', `${API}/messages/send`, {
			raw: toMe('Big', 'x'.repeat(300_000)),
		});
		expect(bodyOf(big).error?.message).toContain('a limit of the gym');
	});

	it('answers 501 for the routes that part 1 does not serve', async () => {
		for (const [method, path] of [
			['GET', '/drafts'],
			['DELETE', `/messages/${'a'.repeat(16)}`],
			['GET', '/threads'],
			['GET', '/labels/INBOX'],
			['POST', '/messages/abc/trash'],
			['GET', '/messages/abc/attachments/x'],
		]) {
			const reply = await api(method, `${API}${path}`);
			expect(reply?.statusCode).toBe(501);
			expect(JSON.stringify(reply?.body)).toContain('Gmail in the test world does not support');
		}
	});

	it('shows its messages and labels in the state view', async () => {
		await sendMail(toMe('Seen'));
		await api('POST', `${API}/labels`, { name: 'Reports' });
		expect(await tenant.state('gmail')).toMatchObject({
			service: 'gmail',
			email: 'person@gmail.test',
			messages: [
				{ labels: ['SENT', 'INBOX', 'UNREAD', 'CATEGORY_PERSONAL'], snippet: 'Hello there' },
			],
			labels: [{ id: 'Label_yqKKQRhV', name: 'Reports' }],
		});
	});

	it('answers 507 when the tenant is full, and keeps the mailbox as it was', async () => {
		const small = await createAiGym({
			enabledProviders: ['gmail'],
			limits: { maxRecordsPerTenant: 4 },
		});
		try {
			const full = await small.createTenant({ id: 'full' });
			const { token } = await full.mintCredential('gmail');
			const send = full.requestHandler({ services: ['gmail'] });
			const statuses: number[] = [];
			for (const subject of ['M0', 'M1']) {
				const reply = await send({
					method: 'POST',
					url: `${API}/messages/send`,
					headers: { authorization: `Bearer ${token}` },
					body: { raw: toMe(subject) },
				});
				statuses.push(reply?.statusCode ?? 0);
			}
			expect(statuses).toEqual([200, 507]);
			expect(await full.state('gmail')).toMatchObject({
				messages: [{ id: '0faedbc3ceb07f962bf66233f3005b8e' }],
			});
			expect((await full.state('gmail')).messages).toHaveLength(1);
		} finally {
			small.close();
		}
	});
});
