import { mock } from 'vitest-mock-extended';

import { assignedId, emptyAccountWorld, fillDates, sameAccountServices, seed } from '../seeding';
import type { SimAdminClient, SimService } from '../sim-admin-client';

describe('seed', () => {
	const service = (slug: string) => ({ slug, hosts: [] }) as unknown as SimService;

	it('seeds the service that owns an id first, and rewrites an id it did not keep in the data of the others', async () => {
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({});
		const refs: Record<string, Record<string, string>> = {
			stripe: { 'customer:acme': 'cus_9fK2' },
			'google-sheets': { 'table:usage': 'sheet-1' },
		};
		admin.seedWorld.mockImplementation(async (_tenant, slug) => refs[slug]);
		const worlds = {
			'google-sheets': {
				entities: [
					{
						ref: 'table:usage',
						rows: [
							['cus_A', 120],
							['cus_AB', 7],
						],
					},
				],
			},
			stripe: { entities: [{ ref: 'customer:acme', name: 'Acme' }] },
		};

		const seeded = await seed(admin, [service('google-sheets'), service('stripe')], worlds, [
			{ text: 'cus_A', ref: 'customer:acme' },
		]);

		expect(seeded.errors).toEqual([]);
		expect(admin.seedWorld.mock.calls.map((call) => call[1])).toEqual(['stripe', 'google-sheets']);
		// The whole id only: `cus_AB` is another record.
		expect(admin.seedWorld.mock.calls[1][2]).toEqual({
			entities: [
				{
					ref: 'table:usage',
					rows: [
						['cus_9fK2', 120],
						['cus_AB', 7],
					],
				},
			],
		});
	});

	it('leaves an id as written when its service keeps it', async () => {
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({});
		const refs: Record<string, Record<string, string>> = { stripe: { 'customer:acme': 'cus_A' } };
		admin.seedWorld.mockImplementation(async (_tenant, slug) => refs[slug] ?? {});
		const worlds = {
			'google-sheets': { entities: [{ ref: 'table:usage', rows: [['cus_A', 120]] }] },
			stripe: { entities: [{ ref: 'customer:acme', id: 'cus_A' }] },
		};

		await seed(admin, [service('google-sheets'), service('stripe')], worlds, [
			{ text: 'cus_A', ref: 'customer:acme' },
		]);

		expect(admin.seedWorld.mock.calls[1][2]).toEqual(worlds['google-sheets']);
	});
});

describe('accounts with no records', () => {
	const service = (slug: string, hosts: string[], modelProvider = false) =>
		({ slug, hosts, modelProvider }) as unknown as SimService;
	const sheets = service('google-sheets', ['sheets.googleapis.com', 'www.googleapis.com']);
	const drive = service('google-drive', ['www.googleapis.com']);
	const slack = service('slack', ['slack.com']);
	const gemini = service(
		'gemini',
		['generativelanguage.googleapis.com', 'www.googleapis.com'],
		true,
	);
	const persona = { ref: 'person:me', name: 'Mia Ops', email: 'mia@acme.test' };

	it('finds the other services of an account by a shared host, and no model provider', () => {
		expect(sameAccountServices([sheets, drive, slack, gemini], [sheets])).toEqual([drive]);
		expect(sameAccountServices([sheets, drive, slack, gemini], [slack])).toEqual([]);
	});

	it('gives the user of the case an account with no records on each service that takes it', async () => {
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({ 'google-sheets': { 'table:leads': 'sheet-1' } });
		admin.seedWorld.mockImplementation(async (_tenant, slug) => {
			if (slug === 'slack') throw new Error('slack takes no world without a team');
			return {};
		});
		const worlds = {
			'google-sheets': { world_version: 1, timezone: 'Europe/Berlin', persona, entities: [] },
		};

		const seeded = await seed(admin, [sheets], worlds, [], [drive, slack]);

		expect(admin.createTenant).toHaveBeenCalledWith(seeded.tenant, [
			'google-sheets',
			'google-drive',
			'slack',
		]);
		expect(admin.seedWorld.mock.calls[1].slice(1)).toEqual([
			'google-drive',
			{ world_version: 1, timezone: 'Europe/Berlin', persona },
		]);
		// A service that refuses the empty account is no error of the seed, and the refs are still read.
		expect(seeded.emptyAccounts).toEqual(['google-drive']);
		expect(seeded.errors).toEqual([]);
		expect(seeded.refsByService).toEqual({ 'google-sheets': { 'table:leads': 'sheet-1' } });
	});

	it('fills a relative date as the date where the workflow runs, not in the zone of the world', async () => {
		vi.useFakeTimers({ now: new Date('2026-12-19T01:20:00Z') });
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({});
		admin.seedWorld.mockResolvedValue({});
		const worlds = { airtable: { timezone: 'UTC', entities: [{ created: '{{date:-1d}}' }] } };

		const seeded = await seed(admin, [service('airtable', [])], worlds, [], [], 'America/New_York');
		vi.useRealTimers();

		expect(admin.seedWorld.mock.calls[0][2]).toEqual({
			timezone: 'UTC',
			entities: [{ created: '2026-12-17' }],
		});
		expect(seeded.timeZones).toEqual({ airtable: 'America/New_York' });
	});
});

describe('assignedId', () => {
	it('gives the id of the service only when the service did not keep the id of the case', () => {
		expect(assignedId('T-1', 'ticket:90041')).toBe('90041');
		expect(assignedId('1234', 'issue:1234')).toBeUndefined();
		expect(assignedId('1234', '100019769:1234')).toBeUndefined();
		expect(assignedId('1234', undefined)).toBeUndefined();
	});
});

describe('fillDates', () => {
	const now = Date.parse('2026-12-02T10:00:00.000Z');

	it('fills a relative date and a relative time, and leaves other text as written', () => {
		expect(fillDates('due {{date:+2d}}, sent {{date:-1d}}', 'UTC', now)).toBe(
			'due 2026-12-04, sent 2026-12-01',
		);
		expect(fillDates('{{datetime:-3h}}', 'UTC', now)).toBe('2026-12-02T07:00:00.000Z');
		expect(fillDates('2026-07-10 {{D2}}', 'UTC', now)).toBe('2026-07-10 {{D2}}');
		expect(fillDates('{{date:+2d|DD/MM}} {{datetime:+1h|HH:mm}}', 'UTC', now)).toBe('04/12 11:00');
		// 2026-12-02 is a Wednesday: the week starts on Monday 2026-11-30.
		expect(fillDates('{{date:week-6d}} {{date:week+4d}}', 'UTC', now)).toBe(
			'2026-11-24 2026-12-04',
		);
		expect(fillDates('{{datetime:week-6d}}', 'America/New_York', now)).toBe(
			'2026-11-24T05:00:00.000Z',
		);
	});

	it('gives the date in the time zone of the world', () => {
		const lateUtc = Date.parse('2026-12-12T15:10:00.000Z');
		expect(fillDates('{{date:-1d}}', 'Asia/Tokyo', lateUtc)).toBe('2026-12-12');
		expect(fillDates('{{date:-1d}}', 'UTC', lateUtc)).toBe('2026-12-11');
		expect(fillDates('{{datetime:+0h|HH:mm}}', 'Asia/Tokyo', lateUtc)).toBe('00:10');
		expect(fillDates('{{datetime:-3h}}', 'Asia/Tokyo', lateUtc)).toBe('2026-12-12T12:10:00.000Z');
	});

	it('counts in calendar months', () => {
		expect(fillDates('{{date:-1mo|YYYY-MM}}', 'UTC', now)).toBe('2026-11');
		expect(fillDates('{{date:-1mo}}', 'UTC', Date.parse('2026-03-31T10:00:00.000Z'))).toBe(
			'2026-02-28',
		);
		expect(fillDates('{{date:+2mo}}', 'UTC', now)).toBe('2027-02-02');
		// 00:30 on 1 March in Tokyo is still 28 February in UTC.
		expect(
			fillDates('{{date:-1mo|YYYY-MM}}', 'Asia/Tokyo', Date.parse('2026-02-28T15:30:00.000Z')),
		).toBe('2026-02');
	});
	it('keeps the calendar day across a clock change', () => {
		// 00:30 in Berlin, one day after the clocks went forward.
		expect(fillDates('{{date:-2d}}', 'Europe/Berlin', Date.parse('2026-03-29T22:30:00.000Z'))).toBe(
			'2026-03-28',
		);
		// 00:30 in Berlin, one day before the clocks go back.
		expect(
			fillDates('{{date:+1mo}}', 'Europe/Berlin', Date.parse('2026-10-23T22:30:00.000Z')),
		).toBe('2026-11-24');
		// A relative time keeps the time of day too.
		const afterChange = Date.parse('2026-03-29T22:30:00.000Z');
		expect(fillDates('{{datetime:-2d}}', 'Europe/Berlin', afterChange)).toBe(
			'2026-03-27T23:30:00.000Z',
		);
		expect(fillDates('{{datetime:-2d|YYYY-MM-DD HH:mm}}', 'Europe/Berlin', afterChange)).toBe(
			'2026-03-28 00:30',
		);
	});
});

describe('emptyAccountWorld', () => {
	it('keeps the user and the time zone of the case, and no record', () => {
		const world = {
			world_version: 1,
			timezone: 'Europe/Berlin',
			persona: { ref: 'person:me', name: 'Mia Ops', email: 'mia@acme.test' },
			people: [{ ref: 'person:jo', name: 'Jo Park' }],
			entities: [{ ref: 'channel:general', kind: 'channel', name: 'general' }],
		};

		expect(emptyAccountWorld([undefined, world])).toEqual({
			world_version: 1,
			timezone: 'Europe/Berlin',
			persona: world.persona,
		});
	});

	it('gives nothing when the case has no user, so the seed uses its default one', () => {
		expect(emptyAccountWorld([])).toBeUndefined();
		expect(emptyAccountWorld([{ world_version: 1 }])).toBeUndefined();
	});
});
