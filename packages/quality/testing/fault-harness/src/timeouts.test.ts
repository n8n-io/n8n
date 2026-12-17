import { parseHookSpecs } from './hooks/spec';
import { licenceEnv, scaledEngineTimers, scaledTimeouts } from './timeouts';

describe('scaledTimeouts', () => {
	it('keeps n8n defaults at scale 1', () => {
		expect(scaledTimeouts(1)).toEqual({
			QUEUE_WORKER_LOCK_DURATION: '60000',
			QUEUE_WORKER_LOCK_RENEW_TIME: '10000',
			QUEUE_WORKER_STALLED_INTERVAL: '30000',
			N8N_GRACEFUL_SHUTDOWN_TIMEOUT: '30',
		});
	});

	it('divides and rounds every timeout', () => {
		expect(scaledTimeouts(7)).toEqual({
			QUEUE_WORKER_LOCK_DURATION: '8571',
			QUEUE_WORKER_LOCK_RENEW_TIME: '1429',
			QUEUE_WORKER_STALLED_INTERVAL: '4286',
			N8N_GRACEFUL_SHUTDOWN_TIMEOUT: '4',
		});
	});

	it('keeps the shutdown timeout at 1 second or more', () => {
		expect(scaledTimeouts(1000).N8N_GRACEFUL_SHUTDOWN_TIMEOUT).toBe('1');
	});

	it('keeps every Bull timeout at 1 ms or more', () => {
		expect(scaledTimeouts(100_000)).toMatchObject({
			QUEUE_WORKER_LOCK_DURATION: '1',
			QUEUE_WORKER_LOCK_RENEW_TIME: '1',
			QUEUE_WORKER_STALLED_INTERVAL: '1',
		});
	});

	it.each([0, 0.5, -1, Number.NaN])('rejects the scale %d', (scale) => {
		expect(() => scaledTimeouts(scale)).toThrow('scale must be 1 or more');
	});
});

describe('scaledEngineTimers', () => {
	it('divides the engine timers and sets them in the given roles', () => {
		const hooks = parseHookSpecs(scaledEngineTimers(30, ['engine']));
		expect(hooks.map((h) => ('values' in h ? h.values : undefined))).toEqual([
			{ queuedMs: 2_000, runningStepMs: 20_000 },
			{ DEFAULT_RECONCILIATION_INTERVAL_MS: 2_000 },
			{ DEFAULT_WAIT_SWEEP_INTERVAL_MS: 2_000 },
		]);
		expect(hooks.every((h) => h.roles?.join() === 'engine')).toBe(true);
	});

	it('marks only the timers that older engines lack as optional', () => {
		expect(scaledEngineTimers(1, ['main']).map((h) => [h.point, h.optional ?? false])).toEqual([
			['engine-staleness', true],
			['engine-reconciliation-interval', true],
			['engine-wait-sweep-interval', false],
		]);
	});

	it('rejects a scale below 1', () => {
		expect(() => scaledEngineTimers(0.5, ['main'])).toThrow('scale must be 1 or more');
	});
});

describe('licenceEnv', () => {
	const licensed = { N8N_LICENSE_CERT: 'cert' };

	it.each([0, 1])('blanks the licence for %d mains', (mains) => {
		expect(licenceEnv(mains, licensed)).toEqual({
			N8N_LICENSE_ACTIVATION_KEY: '',
			N8N_LICENSE_CERT: '',
		});
	});

	it.each([{ N8N_LICENSE_CERT: 'cert' }, { N8N_LICENSE_ACTIVATION_KEY: 'key' }])(
		'adds nothing for a multi-main stack when the shell has %j',
		(shell) => {
			expect(licenceEnv(2, shell)).toEqual({});
		},
	);

	it('fails for a multi-main stack without a licence', () => {
		expect(() => licenceEnv(3, { N8N_LICENSE_CERT: '' })).toThrow(
			'a multi-main stack needs N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT in the environment',
		);
	});
});
