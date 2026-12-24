import {
	createAiGym,
	type Gym,
	type GymResponse,
	type RequestHandler,
	type Tenant,
} from '../../../index';

const C = 'https://www.googleapis.com/calendar/v3';
const EVENTS = `${C}/calendars/primary/events`;
const TOKEN = 'https://oauth2.googleapis.com/token';

type Body = Record<string, unknown> & {
	id?: string;
	items?: Array<Record<string, unknown>>;
	nextPageToken?: string;
	nextSyncToken?: string;
	error?: { code: number; message: string; errors: Array<{ reason: string }> } | string;
};

const bodyOf = (reply: GymResponse | undefined) => reply?.body as Body;

const meeting = (start: string, end: string, fields: Record<string, unknown> = {}) => ({
	start: { dateTime: start, timeZone: 'Europe/Berlin' },
	end: { dateTime: end, timeZone: 'Europe/Berlin' },
	recurrence: [],
	...fields,
});

describe('Google Calendar', () => {
	let gym: Gym;
	let tenant: Tenant;
	let call: RequestHandler;
	let credential: Record<string, unknown>;

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['google-calendar'] });
		tenant = await gym.createTenant({ id: 'calendar' });
		credential = await tenant.mintCredential('google-calendar');
		call = tenant.requestHandler({ services: ['google-calendar'] });
	});

	afterEach(() => gym.close());

	const api = async (
		method: string,
		url: string,
		body?: unknown,
		auth = `Bearer ${String(credential.token)}`,
	) =>
		await call({
			method,
			url,
			headers: { authorization: auth, 'content-type': 'application/json' },
			body,
		});

	const create = async (fields: Record<string, unknown>) =>
		bodyOf(await api('POST', EVENTS, fields));

	it('mints an OAuth credential of the calendar scope', () => {
		expect(credential).toMatchObject({
			service: 'google-calendar',
			email: 'person@acme.test',
			client_id: expect.stringMatching(/\.apps\.googleusercontent\.com$/),
			client_secret: expect.stringMatching(/^GOCSPX-/),
			access_token: credential.token,
			refresh_token: expect.stringMatching(/^1\/\/0gc_/),
			token_type: 'Bearer',
			expires_in: 3599,
			scope:
				'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events',
		});
		expect(credential.token).toMatch(/^ya29\.gc_/);
	});

	it('lists and gets the primary calendar, by "primary" or by email', async () => {
		const list = bodyOf(await api('GET', `${C}/users/me/calendarList`));
		expect(list.items).toEqual([
			expect.objectContaining({
				id: 'person@acme.test',
				accessRole: 'owner',
				primary: true,
				conferenceProperties: {
					allowedConferenceSolutionTypes: ['eventHangout', 'eventNamedHangout', 'hangoutsMeet'],
				},
			}),
		]);
		for (const id of ['primary', 'PERSON%40acme.test']) {
			expect(bodyOf(await api('GET', `${C}/calendars/${id}`))).toEqual({
				kind: 'calendar#calendar',
				etag: 'person@acme.test',
				id: 'person@acme.test',
				summary: 'person@acme.test',
				timeZone: 'UTC',
			});
		}
		const unknown = await api('GET', `${C}/users/me/calendarList/nope%40example.com`);
		expect(unknown?.statusCode).toBe(404);
	});

	it('creates an event with a time, keeps the time zone name and saves the time in UTC', async () => {
		const event = await create(
			meeting('2026-12-15T10:00:00+01:00', '2026-12-15T10:30:00+01:00', {
				summary: 'Team sync',
				attendees: [{ email: 'ann@acme.test' }],
				conferenceData: { createRequest: { requestId: 'r1' } },
			}),
		);

		expect(event).toMatchObject({
			kind: 'calendar#event',
			id: expect.stringMatching(/^ev[0-9a-f]{24}$/),
			status: 'confirmed',
			summary: 'Team sync',
			start: { dateTime: '2026-12-15T09:00:00Z', timeZone: 'Europe/Berlin' },
			end: { dateTime: '2026-12-15T09:30:00Z', timeZone: 'Europe/Berlin' },
			creator: { email: 'person@acme.test', self: true },
			attendees: [{ email: 'ann@acme.test' }],
			hangoutLink: 'https://meet.google.com/abc-defg-hij',
			sequence: 0,
		});
		expect(event.iCalUID).toBe(`${event.id}@google.com`);
		expect(bodyOf(await api('GET', `${EVENTS}/${event.id}`))).toEqual(event);
	});

	it('gives a time without a time zone the time zone of the calendar', async () => {
		const event = await create({
			start: { dateTime: '2026-12-15T09:00:00Z' },
			end: { dateTime: '2026-12-15T10:00:00Z' },
		});
		expect(event.start).toEqual({ dateTime: '2026-12-15T09:00:00Z', timeZone: 'UTC' });
	});

	it('gives the times in the zone of the timeZone parameter, and keeps the zone of the event', async () => {
		await create(meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', { id: 'winter1' }));
		await create(meeting('2026-07-15T02:00:00Z', '2026-07-15T03:00:00Z', { id: 'summer1' }));
		const query = `?timeZone=${encodeURIComponent('America/New_York')}`;

		const event = bodyOf(await api('GET', `${EVENTS}/winter1${query}`));
		expect(event).toMatchObject({
			start: { dateTime: '2026-12-15T04:00:00-05:00', timeZone: 'Europe/Berlin' },
			end: { dateTime: '2026-12-15T05:00:00-05:00', timeZone: 'Europe/Berlin' },
			created: expect.stringMatching(/Z$/),
		});
		const list = bodyOf(await api('GET', `${EVENTS}${query}`));
		expect(list.timeZone).toBe('UTC');
		expect(list.items?.map((item) => item.start)).toEqual([
			{ dateTime: '2026-07-14T22:00:00-04:00', timeZone: 'Europe/Berlin' },
			{ dateTime: '2026-12-15T04:00:00-05:00', timeZone: 'Europe/Berlin' },
		]);
		// Without the parameter, the times are in the zone of the calendar: UTC.
		expect(bodyOf(await api('GET', `${EVENTS}/winter1`)).start).toEqual({
			dateTime: '2026-12-15T09:00:00Z',
			timeZone: 'Europe/Berlin',
		});
	});

	it('refuses a timeZone parameter that is not a time zone', async () => {
		await create(meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', { id: 'winter1' }));
		for (const url of [EVENTS, `${EVENTS}/winter1`]) {
			const reply = await api('GET', `${url}?timeZone=Nowhere`);
			expect(reply?.statusCode).toBe(400);
			expect(bodyOf(reply).error).toMatchObject({ message: 'invalid timeZone' });
		}
	});

	it('creates an all-day event', async () => {
		const event = await create({
			id: 'holiday1',
			start: { date: '2026-12-24' },
			end: { date: '2026-12-25' },
		});
		expect(event).toMatchObject({
			id: 'holiday1',
			start: { date: '2026-12-24' },
			end: { date: '2026-12-25' },
		});
	});

	it.each([
		[{ summary: 'x' }, 'start and end are required'],
		[
			meeting('2026-12-15T10:00:00Z', '2026-12-15T09:00:00Z'),
			'timeRangeEmpty: end must be after start',
		],
		[{ start: { date: '2026-02-30' }, end: { date: '2026-03-01' } }, 'invalid date'],
		[meeting('soon', '2026-12-15T09:00:00Z'), 'invalid dateTime'],
		[{ start: {}, end: { date: '2026-03-01' } }, 'start/end needs date or dateTime'],
	])('refuses the event %j with 400', async (body, message) => {
		const reply = await api('POST', EVENTS, body);
		expect(reply?.statusCode).toBe(400);
		expect(bodyOf(reply).error).toMatchObject({ message, errors: [{ reason: 'badRequest' }] });
	});

	it('refuses an event without body, and an ID that the calendar has', async () => {
		expect(bodyOf(await api('POST', EVENTS)).error).toMatchObject({ message: 'invalid JSON' });
		const body = meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', { id: 'same1' });
		await api('POST', EVENTS, body);
		const reply = await api('POST', EVENTS, body);
		expect(reply?.statusCode).toBe(409);
		expect(bodyOf(reply).error).toMatchObject({ errors: [{ reason: 'duplicate' }] });
	});

	it.each([
		[{ id: 'abc' }, 'Invalid resource id value.'],
		[{ id: 'Upper12' }, 'Invalid resource id value.'],
		[{ id: 'a'.repeat(1025) }, 'Invalid resource id value.'],
		[{ status: 'done' }, 'invalid status'],
		[{ attendees: ['ann@acme.test'] }, 'each attendee needs an email'],
		[{ attendees: [{ displayName: 'Ann' }] }, 'each attendee needs an email'],
		[
			{ attendees: Array.from({ length: 101 }, (_, n) => ({ email: `p${n}@acme.test` })) },
			'too many attendees',
		],
	])('refuses an event with %j', async (fields, message) => {
		const reply = await api(
			'POST',
			EVENTS,
			meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', fields),
		);
		expect(reply?.statusCode).toBe(400);
		expect(bodyOf(reply).error).toMatchObject({ message });
		expect(bodyOf(await api('GET', EVENTS)).items).toEqual([]);
	});

	it('keeps a long event ID as sent, and takes status tentative', async () => {
		const id = 'a'.repeat(200);
		const event = await create(
			meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', { id, status: 'tentative' }),
		);
		expect(event).toMatchObject({ id, status: 'tentative' });
	});

	it('answers 501 for a repeating event, and saves nothing', async () => {
		const reply = await api(
			'POST',
			EVENTS,
			meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z', {
				recurrence: ['RRULE:FREQ=DAILY;COUNT=3'],
			}),
		);
		expect(reply?.statusCode).toBe(501);
		expect(bodyOf(await api('GET', EVENTS)).items).toEqual([]);
	});

	it.each([
		['POST', `${C}/freeBusy`],
		['GET', `${C}/colors`],
		['POST', `${EVENTS}/quickAdd?text=Lunch`],
		['GET', `${EVENTS}/abc/instances`],
		['POST', `${EVENTS}/watch`],
		['GET', `${EVENTS}/watch`],
		['POST', `${C}/calendars`],
		['DELETE', `${C}/calendars/primary`],
		['POST', `${C}/users/me/calendarList`],
	])('answers 501 for %s %s, a route of part 2', async (method, url) => {
		expect((await api(method, url, {}))?.statusCode).toBe(501);
	});

	describe('a list of events', () => {
		beforeEach(async () => {
			await create(
				meeting('2026-12-15T09:00:00Z', '2026-12-15T09:30:00Z', {
					id: 'sync1',
					summary: 'Team sync',
					location: 'Room 4',
				}),
			);
			await create(
				meeting('2026-12-16T13:00:00Z', '2026-12-16T14:00:00Z', {
					id: 'talk1',
					summary: 'Interview',
					attendees: [{ email: 'bob@acme.test' }],
				}),
			);
			await create({
				id: 'holi1',
				summary: 'Holiday',
				start: { date: '2026-12-10' },
				end: { date: '2026-12-11' },
			});
		});

		const ids = async (query: string) =>
			bodyOf(await api('GET', `${EVENTS}${query}`)).items?.map((item) => item.id);

		it('lists the newest event first', async () => {
			expect(await ids('')).toEqual(['holi1', 'talk1', 'sync1']);
		});

		it('keeps the events that overlap the time range', async () => {
			const range = `?timeMin=${encodeURIComponent('2026-12-15T09:15:00Z')}&timeMax=${encodeURIComponent('2026-12-16T13:00:00Z')}`;
			expect(await ids(range)).toEqual(['sync1']);
		});

		it('finds by text in the summary, location or attendees, without case', async () => {
			expect(await ids('?q=ROOM')).toEqual(['sync1']);
			expect(await ids('?q=bob%40')).toEqual(['talk1']);
			expect(await ids('?iCalUID=holi1%40google.com')).toEqual(['holi1']);
		});

		it('sorts by start time when the node asks for it', async () => {
			expect(await ids('?orderBy=startTime&singleEvents=true')).toEqual([
				'holi1',
				'sync1',
				'talk1',
			]);
		});

		it('pages with a token, as the node pages', async () => {
			const first = bodyOf(await api('GET', `${EVENTS}?maxResults=2`));
			expect(first.items?.map((item) => item.id)).toEqual(['holi1', 'talk1']);
			expect(first.nextPageToken).toBe(Buffer.from('c:2').toString('base64url'));
			const second = bodyOf(
				await api('GET', `${EVENTS}?maxResults=2&pageToken=${first.nextPageToken}`),
			);
			expect(second.items?.map((item) => item.id)).toEqual(['sync1']);
			expect(second.nextPageToken).toBeUndefined();
			// As Google: only the last page gives a sync token.
			expect(first.nextSyncToken).toBeUndefined();
			expect(second.nextSyncToken).toEqual(expect.any(String));
		});

		it('gives a sync token on the last page: a list with it keeps the changes since then', async () => {
			const before = Math.floor(Date.now() / 1000);
			const { nextSyncToken } = bodyOf(await api('GET', EVENTS));
			const synced = Number(
				/^c:(\d+)$/.exec(Buffer.from(String(nextSyncToken), 'base64url').toString())?.[1],
			);
			expect(synced).toBeGreaterThanOrEqual(before);
			expect(synced).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));

			const changed = bodyOf(await api('PATCH', `${EVENTS}/talk1`, { summary: 'Interview 2' }));
			await api('DELETE', `${EVENTS}/sync1`);
			const token = (seconds: number) => Buffer.from(`c:${seconds}`).toString('base64url');
			const since = Date.parse(String(changed.updated)) / 1000;
			expect(await ids(`?syncToken=${token(since)}`)).toEqual(
				expect.arrayContaining(['talk1', 'sync1']),
			);
			expect(await ids(`?syncToken=${token(since + 3600)}`)).toEqual([]);
			const bad = await api('GET', `${EVENTS}?syncToken=abc`);
			expect(bad?.statusCode).toBe(400);
			expect(bodyOf(bad).error).toMatchObject({ message: 'invalid syncToken' });
		});

		it.each([
			['?timeMin=yesterday', 'invalid timeMin'],
			['?timeMax=later', 'invalid timeMax'],
			[
				'?timeMin=2026-12-02T00:00:00Z&timeMax=2026-12-01T00:00:00Z',
				'timeMax must be later than timeMin',
			],
			['?orderBy=startTime', 'orderBy=startTime requires singleEvents=true'],
			['?orderBy=title', 'invalid orderBy'],
		])('refuses %s with 400', async (query, message) => {
			const reply = await api('GET', `${EVENTS}${query}`);
			expect(reply?.statusCode).toBe(400);
			expect(bodyOf(reply).error).toMatchObject({ message });
		});

		it('updates an event and raises its sequence, also from a time to all-day', async () => {
			const moved = bodyOf(
				await api('PATCH', `${EVENTS}/sync1`, {
					start: { dateTime: '2026-12-15T10:00:00Z', timeZone: 'Europe/Berlin', date: null },
					end: { dateTime: '2026-12-15T11:00:00Z', timeZone: 'Europe/Berlin', date: null },
					summary: 'Moved',
				}),
			);
			expect(moved).toMatchObject({ summary: 'Moved', location: 'Room 4', sequence: 1 });
			expect(moved.start).toEqual({ dateTime: '2026-12-15T10:00:00Z', timeZone: 'Europe/Berlin' });

			const allDay = bodyOf(
				await api('PUT', `${EVENTS}/sync1`, {
					start: { date: '2026-12-17', dateTime: null },
					end: { date: '2026-12-18', dateTime: null },
				}),
			);
			expect(allDay).toMatchObject({
				start: { date: '2026-12-17' },
				end: { date: '2026-12-18' },
				sequence: 2,
			});
			const late = await api('PATCH', `${EVENTS}/sync1`, { end: { date: '2026-12-01' } });
			expect(late?.statusCode).toBe(400);
			expect((await api('PATCH', `${EVENTS}/nope`, { summary: 'x' }))?.statusCode).toBe(404);
		});

		it('sorts by update time, the oldest change first', async () => {
			await api('PATCH', `${EVENTS}/talk1`, { summary: 'Interview 2' });
			expect(await ids('?orderBy=updated')).toEqual(['holi1', 'sync1', 'talk1']);
		});

		it('keeps the events changed since updatedMin, deleted ones too', async () => {
			const changed = bodyOf(await api('PATCH', `${EVENTS}/talk1`, { summary: 'Interview 2' }));
			await api('DELETE', `${EVENTS}/sync1`);
			const since = encodeURIComponent(String(changed.updated));
			expect(await ids(`?updatedMin=${since}`)).toEqual(expect.arrayContaining(['talk1', 'sync1']));
			expect(await ids('?updatedMin=2999-01-01T00:00:00Z')).toEqual([]);
			expect((await api('GET', `${EVENTS}?updatedMin=soon`))?.statusCode).toBe(400);
		});

		it('searches the email and name of an attendee, not the JSON keys', async () => {
			expect(await ids('?q=email')).toEqual([]);
			expect(await ids('?q=bob')).toEqual(['talk1']);
		});

		it('refuses a page token that it did not make', async () => {
			const reply = await api('GET', `${EVENTS}?pageToken=abc`);
			expect(reply?.statusCode).toBe(400);
			expect(bodyOf(reply).error).toMatchObject({ message: 'invalid pageToken' });
		});

		it('answers 410 to a change of an event that is deleted', async () => {
			await api('DELETE', `${EVENTS}/talk1`);
			const reply = await api('PATCH', `${EVENTS}/talk1`, { summary: 'Back' });
			expect(reply?.statusCode).toBe(410);
			expect(bodyOf(reply).error).toMatchObject({ errors: [{ reason: 'deleted' }] });
		});

		it('records a change to status cancelled as a delete', async () => {
			const reply = await api('PATCH', `${EVENTS}/talk1`, { status: 'cancelled' });
			expect(reply?.statusCode).toBe(200);
			const types = (await tenant.events()).events.map((event) => event.type);
			expect(types.at(-1)).toBe('event.deleted');
			expect(await ids('')).toEqual(['holi1', 'sync1']);
		});

		it('refuses a syncToken together with a filter or an order', async () => {
			const { nextSyncToken } = bodyOf(await api('GET', EVENTS));
			const reply = await api('GET', `${EVENTS}?syncToken=${String(nextSyncToken)}&q=team`);
			expect(reply?.statusCode).toBe(400);
			expect(bodyOf(reply).error).toMatchObject({ message: 'syncToken cannot be used with q' });
		});

		it('answers 410 for an event that is deleted already', async () => {
			expect((await api('DELETE', `${EVENTS}/talk1`))?.statusCode).toBe(204);
			const again = await api('DELETE', `${EVENTS}/talk1`);
			expect(again?.statusCode).toBe(410);
			expect(bodyOf(again).error).toMatchObject({ errors: [{ reason: 'deleted' }] });
			expect(bodyOf(await api('GET', `${EVENTS}/talk1`))).toMatchObject({ sequence: 1 });
		});

		it('deletes an event as cancelled: a list shows it with showDeleted only', async () => {
			const reply = await api('DELETE', `${EVENTS}/talk1`);
			// The content type that the reference Gym sends with a 204.
			expect(reply).toMatchObject({
				statusCode: 204,
				body: '',
				headers: { 'content-type': 'application/json' },
			});
			expect(bodyOf(await api('GET', `${EVENTS}/talk1`))).toMatchObject({
				status: 'cancelled',
				sequence: 1,
			});
			expect(await ids('')).toEqual(['holi1', 'sync1']);
			expect(await ids('?showDeleted=true')).toEqual(['holi1', 'talk1', 'sync1']);
			expect((await api('DELETE', `${EVENTS}/nope`))?.statusCode).toBe(404);
			expect(await tenant.state('google-calendar')).toMatchObject({
				events: expect.arrayContaining([
					{
						calendar_id: 'person@acme.test',
						id: 'talk1',
						summary: 'Interview',
						status: 'cancelled',
					},
				]),
			});
		});
	});

	it('answers 404 for an unknown calendar or event, and 405 for a bad method', async () => {
		expect((await api('GET', `${C}/calendars/nope%40example.com/events`))?.statusCode).toBe(404);
		expect((await api('GET', `${EVENTS}/nope`))?.statusCode).toBe(404);
		expect((await api('DELETE', EVENTS))?.statusCode).toBe(405);
	});

	it('answers 401 without a valid token of the tenant', async () => {
		for (const auth of ['', 'Bearer ya29.bad', 'Bearer ']) {
			const reply = await api('GET', `${C}/calendars/primary`, undefined, auth);
			expect(reply?.statusCode).toBe(401);
			expect(reply?.headers['www-authenticate']).toContain('invalid_token');
		}
	});

	it('answers 501 for the token refresh, which part 2 serves', async () => {
		const reply = await call({
			method: 'POST',
			url: TOKEN,
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: `grant_type=refresh_token&refresh_token=${String(credential.refresh_token)}`,
		});
		expect(reply?.statusCode).toBe(501);
	});
	it('takes a token in the access_token parameter', async () => {
		const url = `${C}/calendars/primary?access_token=${String(credential.token)}`;
		expect((await api('GET', url, undefined, ''))?.statusCode).toBe(200);
	});
});

describe('Google Calendar with the time zone of n8n', () => {
	const NEW_YORK = 'America/New_York';
	const gyms: Gym[] = [];

	afterEach(() => {
		for (const gym of gyms.splice(0)) gym.close();
	});

	const newGym = async (timeZone?: string) => {
		const gym = await createAiGym({ enabledProviders: ['google-calendar'], timeZone });
		gyms.push(gym);
		return gym;
	};

	const apiOf = async (tenant: Tenant) => {
		const { token } = await tenant.mintCredential('google-calendar');
		const call = tenant.requestHandler({ services: ['google-calendar'] });
		return async (method: string, url: string, body?: unknown) =>
			bodyOf(await call({ method, url, headers: { authorization: `Bearer ${token}` }, body }));
	};

	const calendarIn = async (timeZone?: string) =>
		await apiOf(await (await newGym(timeZone)).createTenant({ id: 'zone' }));

	const eventIn = (zone: string, start: string, end: string, fields = {}) => ({
		start: { dateTime: start, timeZone: zone },
		end: { dateTime: end, timeZone: zone },
		...fields,
	});

	it('gives the times in the zone of the calendar, in winter and in summer time', async () => {
		const api = await calendarIn(NEW_YORK);

		const winter = await api(
			'POST',
			EVENTS,
			eventIn(NEW_YORK, '2026-12-15T14:00:00Z', '2026-12-15T15:00:00Z', { id: 'winter1' }),
		);
		expect(winter.start).toEqual({ dateTime: '2026-12-15T09:00:00-05:00', timeZone: NEW_YORK });
		await api(
			'POST',
			EVENTS,
			eventIn(NEW_YORK, '2026-07-15T14:00:00Z', '2026-07-15T15:00:00Z', { id: 'summer1' }),
		);
		const list = await api('GET', EVENTS);
		expect(list.timeZone).toBe(NEW_YORK);
		expect(list.items?.map((item) => item.start)).toEqual([
			{ dateTime: '2026-07-15T10:00:00-04:00', timeZone: NEW_YORK },
			{ dateTime: '2026-12-15T09:00:00-05:00', timeZone: NEW_YORK },
		]);
		expect(await api('GET', `${C}/calendars/primary`)).toMatchObject({ timeZone: NEW_YORK });

		// The `timeZone` parameter wins.
		const berlin = await api('GET', `${EVENTS}/winter1?timeZone=Europe/Berlin`);
		expect(berlin.start).toEqual({ dateTime: '2026-12-15T15:00:00+01:00', timeZone: NEW_YORK });
	});

	it('reads a time without an offset in the zone of the event, or else of the calendar', async () => {
		const api = await calendarIn(NEW_YORK);
		const local = { dateTime: '2026-12-15T09:00:00' };
		const end = { dateTime: '2026-12-15T20:00:00Z' };

		expect((await api('POST', EVENTS, { start: local, end })).start).toEqual({
			dateTime: '2026-12-15T09:00:00-05:00',
			timeZone: NEW_YORK,
		});
		const start = { ...local, timeZone: 'Europe/Berlin' };
		expect((await api('POST', EVENTS, { start, end })).start).toEqual({
			dateTime: '2026-12-15T03:00:00-05:00',
			timeZone: 'Europe/Berlin',
		});
	});

	it.each([
		// An all-day event of 24 December in New York is from 05:00Z to 05:00Z.
		['timeMax=2026-12-24T05:00:00Z', []],
		['timeMax=2026-12-24T05:00:01Z', ['holiday1']],
		['timeMin=2026-12-25T04:59:59Z', ['holiday1']],
		['timeMin=2026-12-25T05:00:00Z', []],
		// The parameter changes only how the times are written.
		['timeMin=2026-12-25T04:59:59Z&timeZone=UTC', ['holiday1']],
	])('keeps an all-day event by the days of the calendar zone: %s', async (query, ids) => {
		const api = await calendarIn(NEW_YORK);
		const start = { date: '2026-12-24' };
		const created = await api('POST', EVENTS, {
			id: 'holiday1',
			start,
			end: { date: '2026-12-25' },
		});
		expect(created.start).toEqual(start);

		const list = await api('GET', `${EVENTS}?${query}`);
		expect(list.items?.map((item) => item.id)).toEqual(ids);
	});

	it.each([
		// 24 December starts at 05:00Z in New York, and at 23:00Z on 23 December in Berlin.
		[NEW_YORK, '2026-12-24T03:00:00Z', false],
		[NEW_YORK, '2026-12-24T05:00:00Z', false],
		[NEW_YORK, '2026-12-24T06:00:00Z', true],
		['Europe/Berlin', '2026-12-23T23:30:00Z', true],
	])(
		'checks a day in %s against the end %s, on create and on update',
		async (zone, dateTime, ok) => {
			const api = await calendarIn(zone);
			const start = { date: '2026-12-24' };
			const end = { dateTime, timeZone: zone };
			const outcome = ok
				? { status: 'confirmed', start }
				: { error: { code: 400, message: 'timeRangeEmpty: end must be after start' } };

			expect(await api('POST', EVENTS, { start, end })).toMatchObject(outcome);

			await api('POST', EVENTS, { id: 'holiday1', start, end: { date: '2026-12-25' } });
			const update = { end: { ...end, date: null } };
			expect(await api('PATCH', `${EVENTS}/holiday1`, update)).toMatchObject(outcome);
			if (!ok) {
				expect((await api('GET', `${EVENTS}/holiday1`)).end).toEqual({ date: '2026-12-25' });
			}
		},
	);

	it('sorts an all-day event by the start of its day in the calendar zone', async () => {
		const api = await calendarIn(NEW_YORK);
		await api('POST', EVENTS, {
			id: 'day24',
			start: { date: '2026-12-24' },
			end: { date: '2026-12-25' },
		});
		// 22:00 on 23 December in New York.
		await api(
			'POST',
			EVENTS,
			eventIn(NEW_YORK, '2026-12-24T03:00:00Z', '2026-12-24T04:00:00Z', { id: 'late23' }),
		);

		const list = await api('GET', `${EVENTS}?orderBy=startTime&singleEvents=true`);
		expect(list.items?.map((item) => item.id)).toEqual(['late23', 'day24']);
	});

	it.each(['Not/AZone', '', undefined])('uses UTC for the zone %j', async (timeZone) => {
		const api = await calendarIn(timeZone);

		expect(await api('GET', `${C}/calendars/primary`)).toMatchObject({ timeZone: 'UTC' });
		const event = await api(
			'POST',
			EVENTS,
			eventIn('Not/AZone', '2026-12-15T14:00:00Z', '2026-12-15T15:00:00Z'),
		);
		expect(event.start).toEqual({ dateTime: '2026-12-15T14:00:00Z', timeZone: 'Not/AZone' });
	});

	it('keeps the moment of each event when a Gym in another zone imports the tenant', async () => {
		const saved = await (await newGym()).createTenant({ id: 'saved' });
		const before = await apiOf(saved);
		await before(
			'POST',
			EVENTS,
			eventIn(NEW_YORK, '2026-12-15T14:00:00Z', '2026-12-15T15:00:00Z', { id: 'winter1' }),
		);
		await before('POST', EVENTS, {
			id: 'holiday1',
			start: { date: '2026-12-24' },
			end: { date: '2026-12-25' },
		});
		const { json } = await saved.exportJson();

		const after = await apiOf(await (await newGym(NEW_YORK)).importTenant(json));

		const list = await after('GET', EVENTS);
		expect(list.timeZone).toBe(NEW_YORK);
		expect(list.items?.map((item) => item.start)).toEqual([
			{ date: '2026-12-24' },
			{ dateTime: '2026-12-15T09:00:00-05:00', timeZone: NEW_YORK },
		]);
	});
});

describe('Google Calendar with Google Sheets', () => {
	it('takes a token of the google service, whose scope has the calendar', async () => {
		const gym = await createAiGym({ enabledProviders: ['google-sheets', 'google-calendar'] });
		const tenant = await gym.createTenant({ id: 'both' });
		const { token } = await tenant.mintCredential('google');
		const reply = await tenant.requestHandler({ services: ['google-calendar'] })({
			method: 'GET',
			url: `${C}/calendars/primary`,
			headers: { authorization: `Bearer ${token}` },
		});
		expect(reply?.statusCode).toBe(200);
		gym.close();
	});
});

describe('A full tenant', () => {
	it('answers 507 and keeps no part of an event that does not fit', async () => {
		const gym = await createAiGym({
			enabledProviders: ['google-calendar'],
			// The primary calendar of the seed is the one record that fits.
			limits: { maxRecordsPerTenant: 1 },
		});
		const tenant = await gym.createTenant({ id: 'full' });
		const { token } = await tenant.mintCredential('google-calendar');
		const call = tenant.requestHandler({ services: ['google-calendar'] });
		const reply = await call({
			method: 'POST',
			url: EVENTS,
			headers: { authorization: `Bearer ${token}` },
			body: meeting('2026-12-15T09:00:00Z', '2026-12-15T10:00:00Z'),
		});
		expect(reply?.statusCode).toBe(507);
		const list = await call({
			method: 'GET',
			url: EVENTS,
			headers: { authorization: `Bearer ${token}` },
		});
		expect(bodyOf(list).items).toEqual([]);
		gym.close();
	});
});
