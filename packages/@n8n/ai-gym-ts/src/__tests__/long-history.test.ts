import { SortedKeys, TenantStore } from '../core/store';
import { createAiGym, type Gym, type GymResponse, type RequestHandler } from '../index';

const GENERAL = 'C01GENERAL1';
const RANDOM = 'C01RANDOM01';

interface History {
	ok: boolean;
	messages: Array<{ text: string; ts: string }>;
	has_more: boolean;
	response_metadata: { next_cursor: string };
}

const historyOf = (reply: GymResponse | undefined) => reply?.body as History;

function toolOutput(reply: GymResponse | undefined) {
	const body = reply?.body as { result: { content: Array<{ text: string }> } };
	return JSON.parse(body.result.content[0].text) as {
		issues: Array<{ id: string }>;
		hasNextPage: boolean;
		cursor?: string;
	};
}

describe('SortedKeys', () => {
	it('keeps keys in order and finds a range with a binary search', () => {
		const keys = new SortedKeys();
		keys.add('c', 30);
		keys.add('a', 10);
		keys.add('b', 20);
		keys.add('b2', 20);

		expect([0, 1, 2, 3].map((at) => keys.keyAt(at))).toEqual(['a', 'b', 'b2', 'c']);
		expect(keys.lowerBound(20)).toBe(1);
		expect(keys.upperBound(20)).toBe(3);
		expect(keys.lowerBound(5)).toBe(0);
		expect(keys.upperBound(99)).toBe(4);

		expect(keys.remove('b2', 20)).toBe(true);
		expect(keys.remove('b2', 20)).toBe(false);
		expect(keys.length).toBe(3);
	});
});

describe('Long histories', () => {
	let gym: Gym;
	let slack: RequestHandler;
	let linear: RequestHandler;
	let slackAuth: Record<string, string>;
	let linearAuth: Record<string, string>;

	beforeEach(async () => {
		gym = await createAiGym();
		const tenant = await gym.createTenant({ id: 'long' });
		slackAuth = { authorization: `Bearer ${(await tenant.mintCredential('slack')).token}` };
		linearAuth = { authorization: `Bearer ${(await tenant.mintCredential('linear')).token}` };
		slack = tenant.requestHandler({ services: ['slack'] });
		linear = tenant.requestHandler({ services: ['linear'] });
	});

	afterEach(() => {
		gym.close();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	const post = async (channel: string, text: string, extra: Record<string, unknown> = {}) => {
		const reply = await slack({
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { ...slackAuth, 'content-type': 'application/json' },
			body: { channel, text, ...extra },
		});
		return reply?.body as { ok: boolean; ts: string };
	};

	const history = async (query: string) =>
		historyOf(
			await slack({
				method: 'GET',
				url: `https://slack.com/api/conversations.history?${query}`,
				headers: slackAuth,
			}),
		);

	const tool = async (name: string, args: Record<string, unknown>) =>
		await linear({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { ...linearAuth, 'content-type': 'application/json' },
			body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
		});

	it('gives each message a unique timestamp in write order, past 10,000 writes in one second', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
		const stamps: string[] = [];
		for (let i = 0; i < 12_000; i++) stamps.push((await post(GENERAL, `m${i}`)).ts);

		expect(new Set(stamps).size).toBe(12_000);
		for (let i = 1; i < stamps.length; i++) {
			expect(Number(stamps[i])).toBeGreaterThan(Number(stamps[i - 1]));
		}
		const page = await history(`channel=${GENERAL}&limit=3`);
		expect(page.messages.map((m) => m.text)).toEqual(['m11999', 'm11998', 'm11997']);
	});

	it('pages a long channel newest first without reading the other records', async () => {
		for (let i = 0; i < 1000; i++) await post(GENERAL, `g${i}`);
		for (let i = 0; i < 10; i++) await post(RANDOM, `r${i}`);
		await post(GENERAL, 'a reply', { thread_ts: '1.000100' });
		const list = vi.spyOn(TenantStore.prototype, 'list');

		const first = await history(`channel=${GENERAL}&limit=2`);
		const second = await history(
			`channel=${GENERAL}&limit=2&cursor=${encodeURIComponent(first.response_metadata.next_cursor)}`,
		);
		const random = await history(`channel=${RANDOM}&limit=100`);

		expect(list).not.toHaveBeenCalled();
		expect(first.messages.map((m) => m.text)).toEqual(['g999', 'g998']);
		expect(second.messages.map((m) => m.text)).toEqual(['g997', 'g996']);
		expect(second.has_more).toBe(true);
		expect(random.messages).toHaveLength(10);
		expect(random.has_more).toBe(false);
	});

	it('reads a time window with oldest, latest and inclusive', async () => {
		const stamps: string[] = [];
		for (let i = 0; i < 10; i++) stamps.push((await post(GENERAL, `w${i}`)).ts);

		const texts = async (query: string) =>
			(await history(`channel=${GENERAL}&${query}`)).messages.map((m) => m.text);

		expect(await texts(`oldest=${stamps[3]}&latest=${stamps[6]}`)).toEqual(['w5', 'w4']);
		expect(await texts(`oldest=${stamps[3]}&latest=${stamps[6]}&inclusive=true`)).toEqual([
			'w6',
			'w5',
			'w4',
			'w3',
		]);
		expect(await texts(`oldest=${stamps[8]}`)).toEqual(['w9']);
		expect(await texts(`latest=${stamps[1]}`)).toEqual(['w0']);
		const windowed = await history(`channel=${GENERAL}&oldest=${stamps[0]}&limit=3`);
		expect(windowed.messages.map((m) => m.text)).toEqual(['w9', 'w8', 'w7']);
		expect(windowed.has_more).toBe(true);
	});

	it('drops a deleted message from the history', async () => {
		const stamps: string[] = [];
		for (let i = 0; i < 5; i++) stamps.push((await post(GENERAL, `d${i}`)).ts);

		await slack({
			method: 'POST',
			url: 'https://slack.com/api/chat.delete',
			headers: { ...slackAuth, 'content-type': 'application/json' },
			body: { channel: GENERAL, ts: stamps[2] },
		});

		const page = await history(`channel=${GENERAL}`);
		expect(page.messages.map((m) => m.text)).toEqual(['d4', 'd3', 'd1', 'd0']);
	});

	it('pages a long issue list and finds issues by identifier without a scan', async () => {
		for (let i = 1; i <= 300; i++) {
			await tool('save_issue', { team: 'ENG', title: `Issue ${i}`, priority: i % 2 ? 1 : 2 });
		}
		const list = vi.spyOn(TenantStore.prototype, 'list');

		const first = toolOutput(await tool('list_issues', { limit: 2 }));
		const second = toolOutput(await tool('list_issues', { limit: 2, cursor: first.cursor }));
		const urgent = toolOutput(await tool('list_issues', { limit: 3, priority: 1 }));
		const found = toolOutput(await tool('get_issue', { id: 'eng-150' }));

		expect(list).not.toHaveBeenCalled();
		expect(first.issues.map((i) => i.id)).toEqual(['ENG-300', 'ENG-299']);
		expect(first.hasNextPage).toBe(true);
		expect(second.issues.map((i) => i.id)).toEqual(['ENG-298', 'ENG-297']);
		expect(urgent.issues.map((i) => i.id)).toEqual(['ENG-299', 'ENG-297', 'ENG-295']);
		expect(found).toMatchObject({ id: 'ENG-150', title: 'Issue 150' });
	});

	it('ends an issue list on the last page', async () => {
		for (let i = 1; i <= 3; i++) await tool('save_issue', { team: 'ENG', title: `Issue ${i}` });

		const page = toolOutput(await tool('list_issues', { limit: 3 }));

		expect(page.issues).toHaveLength(3);
		expect(page.hasNextPage).toBe(false);
		expect(page.cursor).toBeUndefined();
	});
});
