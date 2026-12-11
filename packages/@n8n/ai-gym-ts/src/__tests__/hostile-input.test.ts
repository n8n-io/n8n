import { isDeeperThan } from '../core/http';
import { createAiGym, type Gym, type GymLimits, type GymResponse, type Tenant } from '../index';

const GENERAL = 'C01GENERAL1';

/** A Slack post whose `blocks` nest `depth` arrays, so the body nests `depth + 1` levels. */
const deepPost = (depth: number) =>
	`{"channel":"${GENERAL}","text":"x","blocks":${'['.repeat(depth)}${']'.repeat(depth)}}`;

describe('isDeeperThan', () => {
	it('counts the outer object as depth 1', () => {
		expect(isDeeperThan({ a: [1] }, 2)).toBe(false);
		expect(isDeeperThan({ a: [[1]] }, 2)).toBe(true);
		expect(isDeeperThan('text', 0)).toBe(false);
	});

	it('walks a value of any depth without a stack overflow', () => {
		let deep: unknown[] = [];
		for (let i = 0; i < 200_000; i++) deep = [deep];

		expect(isDeeperThan(deep, 32)).toBe(true);
	});
});

describe('Hostile input', () => {
	const gyms: Gym[] = [];

	afterEach(() => {
		for (const gym of gyms.splice(0)) gym.close();
	});

	async function open(limits: Partial<GymLimits> = {}) {
		const gym = await createAiGym({ limits });
		gyms.push(gym);
		const tenant = await gym.createTenant({ id: 'hostile' });
		return {
			tenant,
			slack: await auth(tenant, 'slack'),
			linear: await auth(tenant, 'linear'),
		};
	}

	async function auth(tenant: Tenant, service: string) {
		const { token } = await tenant.mintCredential(service);
		const handler = tenant.requestHandler({ services: [service] });
		return async (url: string, body: unknown, method = 'POST') =>
			await handler({
				method,
				url,
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body,
			});
	}

	const slackError = (reply: GymResponse | undefined) =>
		(reply?.body as { error?: string } | undefined)?.error ?? 'ok';

	it('answers invalid_json for a Slack body nested deeper than 32 levels, as the reference Gym', async () => {
		const { slack } = await open();
		const post = async (body: unknown) =>
			slackError(await slack('https://slack.com/api/chat.postMessage', body));

		expect(await post(deepPost(31))).toBe('ok');
		expect(await post(deepPost(32))).toBe('invalid_json');
		expect(await post(Buffer.from(deepPost(32)))).toBe('invalid_json');
		expect(await post(JSON.parse(deepPost(32)))).toBe('invalid_json');
		expect(await post(deepPost(100_000))).toBe('invalid_json');
	});

	it('answers invalid_json for a deep object body that JSON text cannot hold', async () => {
		const { slack } = await open();
		let blocks: unknown[] = [];
		for (let i = 0; i < 100_000; i++) blocks = [blocks];

		const reply = await slack('https://slack.com/api/chat.postMessage', {
			channel: GENERAL,
			text: 'x',
			blocks,
		});

		expect(reply).toMatchObject({ statusCode: 200, body: { ok: false, error: 'invalid_json' } });
	});

	it('answers a parse error for a deep MCP body', async () => {
		const { linear } = await open();
		const body = (depth: number) =>
			`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":${'['.repeat(depth)}${']'.repeat(depth)}}}`;

		const ok = await linear('https://mcp.linear.app/mcp', body(30));
		const deep = await linear('https://mcp.linear.app/mcp', body(31));

		expect(ok?.body).toMatchObject({ result: {} });
		expect(deep?.body).toEqual({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32700, message: 'Parse error' },
		});
	});

	it('limits a Slack message to 8,192 UTF-8 bytes, as the reference Gym', async () => {
		const { slack } = await open();
		const post = async (text: string) =>
			slackError(await slack('https://slack.com/api/chat.postMessage', { channel: GENERAL, text }));

		expect(await post('x'.repeat(8192))).toBe('ok');
		expect(await post('x'.repeat(8193))).toBe('msg_too_long');
		expect(await post('é'.repeat(4096))).toBe('ok');
		expect(await post(`${'é'.repeat(4096)}x`)).toBe('msg_too_long');
		const posted = await slack('https://slack.com/api/chat.postMessage', {
			channel: GENERAL,
			text: 'short',
		});
		const ts = (posted?.body as { ts: string } | undefined)?.ts;
		const update = await slack('https://slack.com/api/chat.update', {
			channel: GENERAL,
			ts,
			text: 'x'.repeat(8193),
		});
		expect(slackError(update)).toBe('msg_too_long');
	});

	it('takes other text limits from the limits option', async () => {
		const { slack, linear } = await open({
			maxSlackMessageBytes: 40_000,
			maxLinearDescriptionBytes: 10,
		});

		const post = await slack('https://slack.com/api/chat.postMessage', {
			channel: GENERAL,
			text: 'x'.repeat(40_000),
		});
		const save = await linear('https://mcp.linear.app/mcp', {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: {
				name: 'save_issue',
				arguments: { team: 'ENG', title: 't', description: 'd'.repeat(11) },
			},
		});

		expect(slackError(post)).toBe('ok');
		expect(save?.body).toMatchObject({
			result: {
				content: [
					{ text: 'Error: description is too long (10 bytes at most). Nothing was changed.' },
				],
				isError: true,
			},
		});
	});

	it('limits a Linear description to 1,024 bytes, as the reference Gym', async () => {
		const { linear } = await open();
		const save = async (description: string) =>
			await linear('https://mcp.linear.app/mcp', {
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: { name: 'save_issue', arguments: { team: 'ENG', title: 't', description } },
			});

		expect((await save('d'.repeat(1024)))?.body).not.toMatchObject({ result: { isError: true } });
		expect((await save('d'.repeat(1025)))?.body).toMatchObject({
			result: {
				content: [
					{ text: 'Error: description is too long (1024 bytes at most). Nothing was changed.' },
				],
				isError: true,
			},
		});
	});
});
