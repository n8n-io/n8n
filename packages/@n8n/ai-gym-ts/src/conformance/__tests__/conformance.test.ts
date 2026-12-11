import {
	compareWithGolden,
	type ConformanceGym,
	type ConformanceReply,
	type ConformanceTenant,
	flattenReply,
	type GoldenFile,
	type ProviderConformance,
	type RecordedReply,
	runConformance,
} from '../conformance';

const json = (body: unknown, statusCode = 200): ConformanceReply => ({
	statusCode,
	headers: { 'content-type': 'application/json' },
	body,
});

describe('flattenReply', () => {
	it('flattens the status, the content type and the body, and masks volatile values', () => {
		expect(
			flattenReply(
				json({
					ok: true,
					ts: '1796654585.048109',
					id: '0f8fad5b-d9cb-469f-a165-70867728950e',
					at: '2026-12-11T10:00:00.000Z',
					token: 'xoxb-123',
					cursor: 'abc',
					sheet: 'https://docs.example/d/1abcdefghijklmnopqrstuvwxyzABCDEF/edit',
					items: [],
					meta: {},
					list: [1, 'two'],
				}),
			),
		).toEqual({
			status: '200',
			contentType: '"application/json"',
			'body.ok': 'true',
			'body.ts': '<masked>',
			'body.id': '<masked>',
			'body.at': '<masked>',
			'body.token': '<masked>',
			'body.cursor': '<masked>',
			'body.sheet': '"https://docs.example/d/<doc-id>/edit"',
			'body.items': '[]',
			'body.meta': '{}',
			'body.list[0]': '1',
			'body.list[1]': '"two"',
		});
	});

	it('masks the paths that a case names, also with a global pattern', () => {
		const paths = flattenReply(json({ a: 'C1', b: 'C2' }), [/^body\.[ab]$/g]);
		expect([paths['body.a'], paths['body.b']]).toEqual(['<masked>', '<masked>']);
	});

	it('keys an MCP tool list by name and compares JSON in a text result field by field', () => {
		const paths = flattenReply(
			json({
				result: {
					tools: [{ name: 'b' }, { name: 'a' }],
					content: [{ type: 'text', text: '{"team":"Eng"}' }, { text: '{not json' }],
				},
			}),
		);
		expect(paths['body.result.tools.a.name']).toBe('"a"');
		expect(paths['body.result.tools.b.name']).toBe('"b"');
		expect(paths['body.result.content[0].text#json.team']).toBe('"Eng"');
		expect(paths['body.result.content[1].text']).toBe('"{not json"');
	});

	it('gives null for a reply without a content type', () => {
		expect(flattenReply({ statusCode: 204, body: undefined }).contentType).toBe('null');
	});
});

const recorded = (name: string, paths: Record<string, string>, status = 200): RecordedReply => ({
	name,
	served: true,
	status,
	paths,
});

const golden = (plain: RecordedReply[], seeded = plain): GoldenFile => ({
	header: { producedBy: 'ref@1', platform: 'any', node: 'any', recordedAt: '', masking: '' },
	services: ['notes'],
	modes: { plain, seeded },
});

describe('compareWithGolden', () => {
	const want = [recorded('a', { 'body.x': '1', 'body.y': '2' }), recorded('b', { 'body.z': '3' })];

	it('counts matching calls and paths', () => {
		const result = compareWithGolden(golden(want), { plain: want, seeded: want }, []);
		expect(result).toMatchObject({
			unexpected: [],
			accepted: [],
			calls: 4,
			matchingCalls: 4,
			comparedPaths: 14,
			matchingPaths: 14,
		});
	});

	it('reports a changed, an absent and an extra path, and a missing call', () => {
		const got = [recorded('a', { 'body.x': '9', 'body.extra': '0' })];
		const result = compareWithGolden(golden(want), { plain: got, seeded: want }, []);
		expect(result.unexpected).toEqual([
			{ mode: 'plain', call: 'a', path: 'body.x', golden: '1', actual: '9' },
			{ mode: 'plain', call: 'a', path: 'body.y', golden: '2', actual: '(absent)' },
			{ mode: 'plain', call: 'a', path: 'body.extra', golden: '(absent)', actual: '0' },
			{ mode: 'plain', call: 'b', path: '(served)', golden: 'true', actual: '(absent)' },
			{ mode: 'plain', call: 'b', path: '(status)', golden: '200', actual: '(absent)' },
			{ mode: 'plain', call: 'b', path: 'body.z', golden: '3', actual: '(absent)' },
			{ mode: 'plain', call: 'b', path: '(call)', golden: '(absent)', actual: 'missing' },
		]);
		expect(result.matchingCalls).toBe(2);
	});

	it('accepts the differences of an allow-list entry, by mode, call and path', () => {
		const got = [recorded('a', { 'body.x': '9', 'body.y': '2' }), want[1]];
		const result = compareWithGolden(golden(want), { plain: got, seeded: got }, [
			{ mode: 'plain', calls: ['a'], path: /^body\.x$/, reason: 'differs on purpose' },
		]);
		expect(result.accepted).toEqual([
			{ mode: 'plain', call: 'a', path: 'body.x', golden: '1', actual: '9' },
		]);
		expect(result.unexpected).toEqual([
			{ mode: 'seeded', call: 'a', path: 'body.x', golden: '1', actual: '9' },
		]);
	});

	it('accepts the whole reply of a call when the entry has no path', () => {
		const got = [recorded('a', {}, 500), want[1]];
		const result = compareWithGolden(golden(want), { plain: got, seeded: got }, [
			{ calls: ['a'], reason: 'not served the same way' },
		]);
		expect(result.unexpected).toEqual([]);
		expect(result.accepted).toHaveLength(6);
	});

	it('fails on an allow-list entry without a reason', () => {
		expect(() =>
			compareWithGolden(golden(want), { plain: want, seeded: want }, [
				{ calls: ['a'], reason: ' ' },
			]),
		).toThrow('The allowed difference of a has no reason.');
	});

	it('matches a global path pattern on each path', () => {
		const got = [recorded('a', { 'body.x': '9', 'body.y': '8' }), want[1]];
		const result = compareWithGolden(golden(want), { plain: got, seeded: got }, [
			{ calls: ['a'], path: /^body\./g, reason: 'differs on purpose' },
		]);
		expect(result.unexpected).toEqual([]);
		expect(result.accepted).toHaveLength(4);
	});

	it('lists the calls of an allow-list entry that have no difference', () => {
		const result = compareWithGolden(golden(want), { plain: want, seeded: want }, [
			{ calls: ['a', 'b'], reason: 'stale' },
		]);
		expect(result.unusedAllowances).toEqual([
			{ call: 'a', reason: 'stale' },
			{ call: 'b', reason: 'stale' },
		]);
	});
});

describe('runConformance', () => {
	function fakeGym(answer: (url: string) => ConformanceReply | undefined) {
		const calls: Array<{
			method: string;
			url: string;
			headers: Record<string, string>;
			body: unknown;
		}> = [];
		const tenant: ConformanceTenant = {
			seed: vi.fn(async () => ({})),
			mintCredential: vi.fn(async (service: string) => ({ token: `tok-${service}` })),
			requestHandler: () => async (request) => {
				calls.push(request);
				if (request.url.endsWith('/throw')) throw new Error('boom');
				return answer(request.url);
			},
			destroy: vi.fn(async () => ({})),
		};
		const gym: ConformanceGym = { createTenant: async () => tenant };
		return { gym, tenant, calls };
	}

	const provider = (cases: ProviderConformance['cases']): ProviderConformance => ({
		services: ['notes'],
		cases,
		allowed: [],
	});

	it('records served replies, gaps, missing replies and throws, and keeps values between cases', async () => {
		const { gym, tenant, calls } = fakeGym((url) => {
			if (url.endsWith('/gap')) return json({}, 501);
			if (url.endsWith('/none')) return undefined;
			return json({ id: 'n1' });
		});
		const replies = await runConformance(
			gym,
			provider([
				{
					name: 'create',
					service: 'notes',
					method: 'POST',
					url: 'https://n/create',
					body: { a: 1 },
					keep: (body, memo) => {
						memo.id = (body as { id: string }).id;
					},
				},
				{
					name: 'read',
					service: 'notes',
					method: 'GET',
					url: ({ memo }) => `https://n/${String(memo.id)}`,
					bodyOf: (memo) => ({ id: memo.id }),
				},
				{ name: 'anon', service: 'notes', method: 'GET', url: 'https://n/x', noAuth: true },
				{ name: 'gap', service: 'notes', method: 'GET', url: 'https://n/gap' },
				{ name: 'none', service: 'notes', method: 'GET', url: 'https://n/none' },
				{ name: 'throws', service: 'notes', method: 'GET', url: 'https://n/throw' },
			]),
			'plain',
			't1',
		);
		expect(replies.map(({ name, served, status }) => [name, served, status])).toEqual([
			['create', true, 200],
			['read', true, 200],
			['anon', true, 200],
			['gap', false, 501],
			['none', false, 'none'],
			['throws', false, 'throws'],
		]);
		expect(replies[3].paths).toEqual({});
		expect(calls[0]).toEqual({
			method: 'POST',
			url: 'https://n/create',
			headers: { authorization: 'Bearer tok-notes' },
			body: { a: 1 },
		});
		expect(calls[1]).toMatchObject({ method: 'GET', url: 'https://n/n1', body: { id: 'n1' } });
		expect(calls[2].headers).toEqual({});
		expect(tenant.seed).not.toHaveBeenCalled();
		expect(tenant.destroy).toHaveBeenCalledTimes(1);
	});

	it('seeds each service in seeded mode, and runs afterRun before the tenant goes', async () => {
		const { gym, tenant } = fakeGym(() => json({}));
		const afterRun = vi.fn(async () => {
			expect(tenant.destroy).not.toHaveBeenCalled();
		});
		await runConformance(gym, provider([]), 'seeded', 't2', afterRun);
		expect(tenant.seed).toHaveBeenCalledWith('notes', {});
		expect(afterRun).toHaveBeenCalledWith(tenant);
		expect(tenant.destroy).toHaveBeenCalledTimes(1);
	});

	it('fails on a case of another service, and still destroys the tenant', async () => {
		const { gym, tenant } = fakeGym(() => json({}));
		await expect(
			runConformance(
				gym,
				provider([{ name: 'x', service: 'other', method: 'GET', url: 'https://n/' }]),
				'plain',
				't3',
			),
		).rejects.toThrow('The case x calls other, not a service of the provider.');
		expect(tenant.destroy).toHaveBeenCalledTimes(1);
	});

	it('uses the OAuth access token of a credential without a token', async () => {
		const { gym, tenant, calls } = fakeGym(() => json({}));
		vi.mocked(tenant.mintCredential).mockResolvedValue({ access_token: 'ya-1' });
		await runConformance(
			gym,
			provider([{ name: 'x', service: 'notes', method: 'GET', url: 'https://n/' }]),
			'plain',
			't4',
		);
		expect(calls[0].headers).toEqual({ authorization: 'Bearer ya-1' });
	});

	it('sends the token in the header and with the prefix of the credential', async () => {
		const { gym, tenant, calls } = fakeGym(() => json({}));
		vi.mocked(tenant.mintCredential).mockResolvedValue({
			token: 'k-1',
			header: 'x-api-key',
			prefix: '',
		});
		await runConformance(
			gym,
			provider([{ name: 'x', service: 'notes', method: 'GET', url: 'https://n/' }]),
			'plain',
			't5',
		);
		expect(calls[0].headers).toEqual({ 'x-api-key': 'k-1' });
	});
});
