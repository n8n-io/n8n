/**
 * Repeatable 5-10x Non-Functional Quality (NFQ) & Instance Sizing profiles.
 *
 * Designed to run against the `n8n-containers` stack harness with fixed
 * container memory limits and Redis `noeviction` so regressions in OOM
 * safety, payload offloading, or queue backpressure fail CI deterministically.
 */

export type ScaleProfileId =
	| 'steady-5x'
	| 'burst-10x-large-payload'
	| 'redis-noeviction-saturation';

export interface ScaleSizingProfile {
	readonly id: ScaleProfileId;
	readonly description: string;
	readonly multiplier: 5 | 10;
	readonly mains: number;
	readonly workers: number;
	readonly workerMemoryMb: number;
	readonly redisMaxMemoryMb: number;
	readonly redisEvictionPolicy: 'noeviction';
	readonly payloadBytes: number;
	readonly targetRps: number;
	readonly durationSeconds: number;
	readonly slo: {
		readonly maxOomKills: 0;
		readonly maxLostAcceptedExecutions: 0;
		readonly maxP99LatencyMs: number;
		readonly requireBackpressureResponses: boolean;
		readonly requireBlobOffload: boolean;
	};
}

export interface ScaleRunObservation {
	readonly profileId: ScaleProfileId;
	readonly oomKills: number;
	readonly lostAcceptedExecutions: number;
	readonly p99LatencyMs: number;
	readonly peakWorkerRssMb: number;
	readonly blobOffloadCount: number;
	readonly status429Count: number;
	readonly status503Count: number;
}

export interface ScaleSloEvaluation {
	readonly passed: boolean;
	readonly violations: readonly string[];
}

export const SCALE_5X_10X_PROFILES: Record<ScaleProfileId, ScaleSizingProfile> = {
	'steady-5x': {
		id: 'steady-5x',
		description: '5x steady webhook throughput with bounded memory and zero OOM kills',
		multiplier: 5,
		mains: 2,
		workers: 2,
		workerMemoryMb: 1024,
		redisMaxMemoryMb: 256,
		redisEvictionPolicy: 'noeviction',
		payloadBytes: 32 * 1024,
		targetRps: 250,
		durationSeconds: 180,
		slo: {
			maxOomKills: 0,
			maxLostAcceptedExecutions: 0,
			maxP99LatencyMs: 1500,
			requireBackpressureResponses: false,
			requireBlobOffload: false,
		},
	},
	'burst-10x-large-payload': {
		id: 'burst-10x-large-payload',
		description: '10x burst with 15 MiB payloads verifying BlobRef offload and zero OOM',
		multiplier: 10,
		mains: 2,
		workers: 4,
		workerMemoryMb: 1024,
		redisMaxMemoryMb: 256,
		redisEvictionPolicy: 'noeviction',
		payloadBytes: 15 * 1024 * 1024,
		targetRps: 50,
		durationSeconds: 120,
		slo: {
			maxOomKills: 0,
			maxLostAcceptedExecutions: 0,
			maxP99LatencyMs: 4000,
			requireBackpressureResponses: false,
			requireBlobOffload: true,
		},
	},
	'redis-noeviction-saturation': {
		id: 'redis-noeviction-saturation',
		description:
			'Redis noeviction saturation verifying clean 429/503 shedding and zero silent queue drops',
		multiplier: 10,
		mains: 2,
		workers: 1,
		workerMemoryMb: 1024,
		redisMaxMemoryMb: 64,
		redisEvictionPolicy: 'noeviction',
		payloadBytes: 256 * 1024,
		targetRps: 400,
		durationSeconds: 90,
		slo: {
			maxOomKills: 0,
			maxLostAcceptedExecutions: 0,
			maxP99LatencyMs: 2500,
			requireBackpressureResponses: true,
			requireBlobOffload: false,
		},
	},
};

export function buildContainerScaleEnv(profile: ScaleSizingProfile): Record<string, string> {
	return {
		EXECUTIONS_MODE: 'queue',
		N8N_REDIS_MAXMEMORY_POLICY: profile.redisEvictionPolicy,
		N8N_REDIS_MAXMEMORY_MB: String(profile.redisMaxMemoryMb),
		N8N_WORKER_MEMORY_LIMIT_MB: String(profile.workerMemoryMb),
		N8N_MEMORY_GUARD_ENABLED: 'true',
		N8N_PAYLOAD_OFFLOAD_ENABLED: 'true',
	};
}

export function evaluateScaleSlo(
	profile: ScaleSizingProfile,
	observation: ScaleRunObservation,
): ScaleSloEvaluation {
	const violations: string[] = [];

	if (observation.profileId !== profile.id) {
		violations.push(
			`Observation profileId (${observation.profileId}) does not match evaluated profile (${profile.id})`,
		);
	}

	const numericMetrics: ReadonlyArray<readonly [string, number]> = [
		['oomKills', observation.oomKills],
		['lostAcceptedExecutions', observation.lostAcceptedExecutions],
		['p99LatencyMs', observation.p99LatencyMs],
		['peakWorkerRssMb', observation.peakWorkerRssMb],
		['blobOffloadCount', observation.blobOffloadCount],
		['status429Count', observation.status429Count],
		['status503Count', observation.status503Count],
	];

	for (const [metricName, value] of numericMetrics) {
		if (!Number.isFinite(value) || value < 0) {
			violations.push(`Metric ${metricName} must be a finite non-negative number (got ${value})`);
		}
	}

	if (Number.isFinite(observation.oomKills) && observation.oomKills > profile.slo.maxOomKills) {
		violations.push(
			`Observed ${observation.oomKills} OOM kills (limit: ${profile.slo.maxOomKills})`,
		);
	}

	if (
		Number.isFinite(observation.lostAcceptedExecutions) &&
		observation.lostAcceptedExecutions > profile.slo.maxLostAcceptedExecutions
	) {
		violations.push(
			`Lost ${observation.lostAcceptedExecutions} accepted executions (limit: ${profile.slo.maxLostAcceptedExecutions})`,
		);
	}

	if (
		Number.isFinite(observation.p99LatencyMs) &&
		observation.p99LatencyMs > profile.slo.maxP99LatencyMs
	) {
		violations.push(
			`p99 latency ${observation.p99LatencyMs}ms exceeded SLO (${profile.slo.maxP99LatencyMs}ms)`,
		);
	}

	if (
		Number.isFinite(observation.peakWorkerRssMb) &&
		observation.peakWorkerRssMb > profile.workerMemoryMb
	) {
		violations.push(
			`Peak worker RSS (${observation.peakWorkerRssMb} MiB) exceeded container limit (${profile.workerMemoryMb} MiB)`,
		);
	}

	if (
		profile.slo.requireBlobOffload &&
		Number.isFinite(observation.blobOffloadCount) &&
		observation.blobOffloadCount <= 0
	) {
		violations.push(
			'Expected BlobRef payload offloading during large-payload burst, but offload count was 0',
		);
	}

	if (
		profile.slo.requireBackpressureResponses &&
		Number.isFinite(observation.status429Count) &&
		Number.isFinite(observation.status503Count) &&
		observation.status429Count + observation.status503Count <= 0
	) {
		violations.push(
			'Expected fail-closed 429/503 backpressure responses during saturation, but observed 0',
		);
	}

	return {
		passed: violations.length === 0,
		violations,
	};
}
