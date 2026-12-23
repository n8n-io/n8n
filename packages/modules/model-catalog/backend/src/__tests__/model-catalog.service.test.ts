import type { Logger, ModuleRegistry } from '@n8n/backend-common';

import type { ModelCatalogFetcher } from '../model-catalog-fetcher';
import { ModelCatalogService } from '../model-catalog.service';

const MINUTE = 60_000;
const REV_A = 'aaaaaaaaaaaaaaaa';
const REV_B = 'bbbbbbbbbbbbbbbb';

const catalogText = (revision: string, models: Record<string, unknown> = { 'gpt-x': {} }) =>
	JSON.stringify({
		schemaVersion: 1,
		revision,
		notice: 'Test notice',
		providers: {
			openai: { models },
			'aws-bedrock': { models: { 'anthropic.claude': { name: 'Claude' } } },
		},
	});

let now: number;
/** The revision that `v1/current` names, or why the request fails. */
let pointer: { ok: true; value: string } | { ok: false; reason: string };
let catalogs: Record<string, string>;

const fetcher = {
	fetchPointer: vi.fn(async () =>
		pointer.ok
			? { ok: true as const, value: JSON.stringify({ revision: pointer.value }) }
			: pointer,
	),
	fetchCatalog: vi.fn(async (_url: string, revision: string) =>
		revision in catalogs
			? { ok: true as const, value: catalogs[revision] }
			: { ok: false as const, reason: 'HTTP 404' },
	),
};

const logger = {
	scoped: () => logger,
	info: vi.fn(),
	warn: vi.fn(),
	debug: vi.fn(),
	error: vi.fn(),
};

const createService = ({ enabled = true } = {}) =>
	new ModelCatalogService(
		logger as unknown as Logger,
		{ eligibleModules: enabled ? ['model-catalog'] : [] } as unknown as ModuleRegistry,
		fetcher as unknown as ModelCatalogFetcher,
	);

/** A service that holds REV_A. */
const loadedService = async () => {
	const service = createService();
	service.start();
	await vi.waitFor(() => expect(service.getCatalog()?.revision).toBe(REV_A));
	vi.clearAllMocks();
	return service;
};

// The service loads the validation module on the first refresh. Load it here, so that `settle()`
// is long enough also for a test that runs on its own.
beforeAll(async () => {
	await import('../catalog-validation.js');
});

/** Lets a refresh that a read started run to its end. */
const settle = async () => await new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	now = 1_000_000;
	vi.spyOn(Date, 'now').mockImplementation(() => now);
	vi.spyOn(Math, 'random').mockReturnValue(0.5);
	pointer = { ok: true, value: REV_A };
	catalogs = { [REV_A]: catalogText(REV_A) };
	vi.clearAllMocks();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('ModelCatalogService', () => {
	describe('first fetch', () => {
		it('loads the catalog that the pointer names', async () => {
			const service = await loadedService();

			expect(service.getCatalog()?.catalog.providers.openai.models).toHaveProperty('gpt-x');
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('returns no catalog while the host is unreachable, and retries after the backoff', async () => {
			pointer = { ok: false, reason: 'v1/current: ECONNREFUSED' };
			const service = createService();
			service.start();
			await settle();

			expect(service.getCatalog()).toBeUndefined();
			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);

			now += MINUTE - 1;
			service.getCatalog();
			await settle();
			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);

			pointer = { ok: true, value: REV_A };
			now += 1;
			service.getCatalog();
			await settle();
			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(2);
			expect(service.getCatalog()?.revision).toBe(REV_A);
			expect(logger.info).toHaveBeenCalledWith('The model catalog refresh works again');
		});
	});

	describe('without start()', () => {
		it('fetches on the first read, as on a worker', async () => {
			const service = createService();

			expect(service.getCatalog()).toBeUndefined();
			await vi.waitFor(() => expect(service.getCatalog()?.revision).toBe(REV_A));
			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);
		});
	});

	describe('refresh', () => {
		it('makes no request while the catalog is fresh', async () => {
			const service = await loadedService();

			now += 59 * MINUTE;
			service.getCatalog();
			await settle();

			expect(fetcher.fetchPointer).not.toHaveBeenCalled();
		});

		it('checks only the pointer when the revision did not change', async () => {
			const service = await loadedService();

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();
			service.getCatalog();
			await settle();

			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);
			expect(fetcher.fetchCatalog).not.toHaveBeenCalled();
		});

		it('swaps to a new revision and leaves the old snapshot as it was', async () => {
			const service = await loadedService();
			const old = service.getCatalog();
			pointer = { ok: true, value: REV_B };
			catalogs[REV_B] = catalogText(REV_B, { 'gpt-y': {} });

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();

			expect(service.getCatalog()?.revision).toBe(REV_B);
			expect(service.getModel('openai', 'gpt-y')).toEqual({});
			expect(old?.revision).toBe(REV_A);
			expect(old?.catalog.providers.openai.models).toHaveProperty('gpt-x');
		});

		it('starts one refresh for many reads at the same time', async () => {
			const service = await loadedService();

			now += 60 * MINUTE;
			for (let i = 0; i < 100; i++) service.getCatalog();
			await settle();

			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);
		});

		it.each([
			['a pointer request that fails', () => (pointer = { ok: false, reason: 'HTTP 500' })],
			['a pointer that is not valid', () => (pointer = { ok: true, value: 'not json' })],
			['a catalog request that fails', () => (pointer = { ok: true, value: REV_B })],
			[
				'a catalog that is not valid',
				() => {
					pointer = { ok: true, value: REV_B };
					catalogs[REV_B] = '{"schemaVersion": 2}';
				},
			],
		])('keeps the last good catalog after %s, and backs off', async (_name, breakIt) => {
			const service = await loadedService();
			breakIt();

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();

			expect(service.getCatalog()?.revision).toBe(REV_A);
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(1);
		});

		it('does not download a rejected revision again, and loads the next one', async () => {
			const service = await loadedService();
			pointer = { ok: true, value: REV_B };
			catalogs[REV_B] = '{"schemaVersion": 2}';

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();
			now += 30 * MINUTE;
			service.getCatalog();
			await settle();

			expect(fetcher.fetchPointer).toHaveBeenCalledTimes(2);
			expect(fetcher.fetchCatalog).toHaveBeenCalledTimes(1);
			expect(service.getCatalog()?.revision).toBe(REV_A);

			pointer = { ok: true, value: 'cccccccccccccccc' };
			catalogs.cccccccccccccccc = catalogText('cccccccccccccccc');
			now += 60 * MINUTE;
			service.getCatalog();
			await settle();

			expect(service.getCatalog()?.revision).toBe('cccccccccccccccc');
		});

		it('downloads a revision again after a body that is not JSON', async () => {
			const service = await loadedService();
			pointer = { ok: true, value: REV_B };
			catalogs[REV_B] = '<html>Bad gateway</html>';

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();
			catalogs[REV_B] = catalogText(REV_B);
			now += 30 * MINUTE;
			service.getCatalog();
			await settle();

			expect(fetcher.fetchCatalog).toHaveBeenCalledTimes(2);
			expect(service.getCatalog()?.revision).toBe(REV_B);
		});

		it('warns for an outage that comes after a rejected revision', async () => {
			const service = await loadedService();
			pointer = { ok: true, value: REV_B };
			catalogs[REV_B] = '{"schemaVersion": 2}';

			now += 60 * MINUTE;
			service.getCatalog();
			await settle();
			now += 30 * MINUTE;
			service.getCatalog();
			await settle();
			pointer = { ok: false, reason: 'HTTP 503' };
			now += 60 * MINUTE;
			service.getCatalog();
			await settle();

			expect(logger.warn).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenLastCalledWith(
				expect.any(String),
				expect.objectContaining({ reason: 'HTTP 503', failureCount: 1 }),
			);
		});

		it('says that model data is unknown when the first load fails', async () => {
			pointer = { ok: false, reason: 'HTTP 500' };
			createService().start();
			await settle();

			expect(logger.warn).toHaveBeenCalledWith(
				'Could not load the model catalog. Model data is unknown until a refresh works',
				expect.objectContaining({ reason: 'HTTP 500' }),
			);
		});

		it('warns once for a run of failures, then logs at debug level', async () => {
			pointer = { ok: false, reason: 'HTTP 500' };
			const service = createService();
			service.start();
			await settle();
			now += 2 * MINUTE;
			service.getCatalog();
			await settle();

			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.debug).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ reason: 'HTTP 500', failureCount: 2 }),
			);
		});

		it('logs an unexpected error and does not reject', async () => {
			fetcher.fetchPointer.mockRejectedValueOnce(new Error('bug'));
			const service = createService();

			service.start();
			await settle();

			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(service.getCatalog()).toBeUndefined();
		});
	});

	describe('getModel', () => {
		it.each([
			['an exact match', 'openai', 'gpt-x', {}],
			['a host alias', 'amazon-bedrock', 'anthropic.claude', { name: 'Claude' }],
			['an unknown host', 'mistral', 'gpt-x', undefined],
			['an unknown model', 'openai', 'gpt-z', undefined],
			['a name of an object property', 'openai', 'constructor', undefined],
			['a host that is a name of an object property', 'toString', 'gpt-x', undefined],
		])('returns the right value for %s', async (_name, host, model, expected) => {
			const service = await loadedService();

			expect(service.getModel(host, model)).toEqual(expected);
		});

		it('finds a model ID with a slash', async () => {
			catalogs[REV_A] = catalogText(REV_A, { 'meta/llama-4': { name: 'Llama' } });
			const service = await loadedService();

			expect(service.getModel('openai', 'meta/llama-4')).toEqual({ name: 'Llama' });
		});
	});

	describe('when the module is not enabled', () => {
		it('makes no request and returns nothing', async () => {
			const service = createService({ enabled: false });

			service.start();
			await settle();

			expect(service.getCatalog()).toBeUndefined();
			expect(service.getModel('openai', 'gpt-x')).toBeUndefined();
			expect(fetcher.fetchPointer).not.toHaveBeenCalled();
		});
	});
});
