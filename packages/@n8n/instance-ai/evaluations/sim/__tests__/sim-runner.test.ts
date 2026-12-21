import type { NodeCoverage } from '../coverage';
import type { SimService } from '../sim-admin-client';
import { caseNames, faultPlan, httpRequestLine, lateDataServices } from '../sim-runner';

const simService = (slug: string) => ({ slug }) as SimService;

describe('faultPlan', () => {
	it('answers 401 for the whole run when access is revoked, whatever count is stored', () => {
		expect(faultPlan({ type: 'revoke_tokens', count: 1 })).toEqual({ status: 401, count: 1000 });
	});

	it('keeps a rate limit and a 5xx code, and always fails one call or more', () => {
		expect(faultPlan({ type: 'force_429', count: 2 })).toEqual({ status: 429, count: 2 });
		expect(faultPlan({ type: 'force_status', code: 502 })).toEqual({ status: 502, count: 1 });
		expect(faultPlan({ type: 'force_status', code: 404, count: 0 })).toEqual({
			status: 503,
			count: 1,
		});
	});
});

describe('caseNames', () => {
	it('finds a host in the request or a scenario, and not one that only a seeded workflow names', () => {
		const caseInfo = {
			userRequest: 'Fetch https://API.acme-shop.test/orders every hour',
			history: 'Workflow "Digest": [{"parameters":{"url":"https://hooks.acme-shop.test/in"}}]',
			scenarios: [
				{
					name: 's',
					description: '',
					dataSetup: 'status.acme-shop.test is down',
					successCriteria: '',
				},
			],
		};
		expect(caseNames(caseInfo, 'api.acme-shop.test')).toBe(true);
		expect(caseNames(caseInfo, 'hooks.acme-shop.test')).toBe(false);
		expect(caseNames(caseInfo, 'status.acme-shop.test')).toBe(true);
		expect(caseNames(caseInfo, 'www.flightaware.com')).toBe(false);
	});

	it('matches the whole host only', () => {
		const caseInfo = {
			userRequest:
				'Poll api.acme-shop.test.evil and x.api.acme-shop.test.\nThen status.acme-shop.test.',
			scenarios: [],
		};
		expect(caseNames(caseInfo, 'api.acme-shop.test')).toBe(false);
		expect(caseNames(caseInfo, 'status.acme-shop.test')).toBe(true);
		expect(
			caseNames({ ...caseInfo, userRequest: 'Line\napi.acme-shop.test' }, 'api.acme-shop.test'),
		).toBe(true);
	});
});

describe('httpRequestLine', () => {
	it('gives the method the node sends, without the secrets of the URL', () => {
		expect(
			httpRequestLine({
				name: 'Search',
				type: 'n8n-nodes-base.httpRequest',
				parameters: { url: 'https://api.search.test/v1?q=x&api_key=abc123' },
			}),
		).toBe('GET https://api.search.test/v1?q=x&[REDACTED]');
		expect(
			httpRequestLine({
				name: 'GQL',
				type: 'n8n-nodes-base.graphql',
				parameters: { endpoint: 'https://shop.test/graphql' },
			}),
		).toBe('POST https://shop.test/graphql');
		expect(
			httpRequestLine({
				name: 'Read',
				type: 'n8n-nodes-base.jinaAi',
				parameters: { url: 'https://x.test' },
			}),
		).toBeUndefined();
	});
});

describe('lateDataServices', () => {
	const gmail = simService('gmail');
	const search = simService('search');
	const slack = simService('slack');
	const sheets = simService('sheets');

	it('leaves out covered services, services a node cannot sign in to, and the polling trigger service', () => {
		const trigger: NodeCoverage = { kind: 'service', service: gmail };
		const coverage = new Map<string, NodeCoverage>([
			['New Email', trigger],
			['Search', { kind: 'service', service: search }],
			['Post', { kind: 'service', service: slack }],
			['Read', { kind: 'service', service: sheets }],
			['Read again', { kind: 'mocked', reason: 'no credential', service: sheets }],
		]);

		const covered = (c: NodeCoverage) => c.kind === 'service' && c.service === slack;
		expect(lateDataServices(coverage, covered, trigger)).toEqual([search]);
		expect(lateDataServices(coverage, covered)).toEqual([gmail, search]);
	});
});
