import { describe, expect, it } from 'vitest';

import {
	buildContainerScaleEnv,
	evaluateScaleSlo,
	SCALE_5X_10X_PROFILES,
} from '../nfq/scale-5x-10x.profile';

describe('SCALE_5X_10X_PROFILES', () => {
	it('builds container environment with Redis noeviction and memory guard enabled', () => {
		const env = buildContainerScaleEnv(SCALE_5X_10X_PROFILES['redis-noeviction-saturation']);
		expect(env).toMatchObject({
			EXECUTIONS_MODE: 'queue',
			N8N_REDIS_MAXMEMORY_POLICY: 'noeviction',
			N8N_REDIS_MAXMEMORY_MB: '64',
			N8N_MEMORY_GUARD_ENABLED: 'true',
			N8N_PAYLOAD_OFFLOAD_ENABLED: 'true',
		});
	});

	it('passes SLO when 10x burst offloads blobs with zero OOM and zero lost jobs', () => {
		const profile = SCALE_5X_10X_PROFILES['burst-10x-large-payload'];
		const result = evaluateScaleSlo(profile, {
			profileId: profile.id,
			oomKills: 0,
			lostAcceptedExecutions: 0,
			p99LatencyMs: 1850,
			peakWorkerRssMb: 740,
			blobOffloadCount: 420,
			status429Count: 12,
			status503Count: 0,
		});

		expect(result).toEqual({ passed: true, violations: [] });
	});

	it('fails SLO on OOM kill, silent queue loss, or missing backpressure shedding', () => {
		const profile = SCALE_5X_10X_PROFILES['redis-noeviction-saturation'];
		const result = evaluateScaleSlo(profile, {
			profileId: profile.id,
			oomKills: 1,
			lostAcceptedExecutions: 50,
			p99LatencyMs: 3100,
			peakWorkerRssMb: 1100,
			blobOffloadCount: 0,
			status429Count: 0,
			status503Count: 0,
		});

		expect(result.passed).toBe(false);
		expect(result.violations).toHaveLength(5);
	});

	it('fails closed on NaN metrics, negative metrics, and profileId mismatches', () => {
		const profile = SCALE_5X_10X_PROFILES['redis-noeviction-saturation'];
		const nanResult = evaluateScaleSlo(profile, {
			profileId: 'steady-5x',
			oomKills: Number.NaN,
			lostAcceptedExecutions: Number.NaN,
			p99LatencyMs: Number.NaN,
			peakWorkerRssMb: Number.NaN,
			blobOffloadCount: Number.NaN,
			status429Count: Number.NaN,
			status503Count: Number.NaN,
		});
		expect(nanResult.passed).toBe(false);
		expect(nanResult.violations.length).toBeGreaterThan(0);

		const negResult = evaluateScaleSlo(profile, {
			profileId: profile.id,
			oomKills: 0,
			lostAcceptedExecutions: 0,
			p99LatencyMs: 100,
			peakWorkerRssMb: 100,
			blobOffloadCount: 0,
			status429Count: -1,
			status503Count: 0,
		});
		expect(negResult.passed).toBe(false);
	});
});
