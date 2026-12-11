import { describe, expect, test } from 'vitest';

import {
	isClusterInfoHealthy,
	isClusterTopologyComplete,
	parseClusterInfo,
	parseClusterSlots,
	parseMovedError,
	type RedisClusterSlotRange,
} from '../services/redis-cluster';

const SAMPLE_CLUSTER_INFO = [
	'cluster_state:ok',
	'cluster_slots_assigned:16384',
	'cluster_slots_ok:16384',
	'cluster_slots_pfail:0',
	'cluster_slots_fail:0',
	'cluster_known_nodes:3',
	'cluster_size:3',
	'cluster_current_epoch:3',
].join('\r\n');

const SAMPLE_SLOT_RANGES: RedisClusterSlotRange[] = [
	{ start: 0, end: 5460, master: { host: '172.20.0.2', port: 6379, nodeId: 'node-1' } },
	{ start: 5461, end: 10922, master: { host: '172.20.0.3', port: 6379, nodeId: 'node-2' } },
	{ start: 10923, end: 16383, master: { host: '172.20.0.4', port: 6379, nodeId: 'node-3' } },
];

describe('parseClusterInfo and isClusterInfoHealthy', () => {
	test('parses healthy CLUSTER INFO output and checks expected node count', () => {
		const info = parseClusterInfo(SAMPLE_CLUSTER_INFO);

		expect(info).toMatchObject({
			clusterState: 'ok',
			clusterSlotsAssigned: 16384,
			clusterSlotsOk: 16384,
			clusterSlotsPfail: 0,
			clusterSlotsFail: 0,
			clusterKnownNodes: 3,
			clusterSize: 3,
		});
		expect(isClusterInfoHealthy(info, 3)).toBe(true);
		expect(isClusterInfoHealthy(info, 6)).toBe(false);
		expect(isClusterInfoHealthy({ ...info, clusterState: 'fail' }, 3)).toBe(false);
		expect(isClusterInfoHealthy({ ...info, clusterSlotsAssigned: 16383 }, 3)).toBe(false);
	});

	test('rejects malformed or missing CLUSTER INFO fields', () => {
		expect(() => parseClusterInfo('ERR This instance has cluster support disabled')).toThrow(
			/missing cluster_state/,
		);
		expect(() => parseClusterInfo('cluster_state:ok\ncluster_slots_assigned:bad')).toThrow(
			/cluster_slots_assigned/,
		);
	});
});

describe('parseClusterSlots and isClusterTopologyComplete', () => {
	test('parses and sorts CLUSTER SLOTS responses and validates complete coverage', () => {
		const raw = [
			[10923, 16383, ['172.20.0.4', 6379, 'node-3']],
			[0, 5460, ['172.20.0.2', 6379, 'node-1']],
			[5461, 10922, ['172.20.0.3', 6379, 'node-2']],
		];

		const ranges = parseClusterSlots(raw);
		expect(ranges).toEqual(SAMPLE_SLOT_RANGES);
		expect(isClusterTopologyComplete(ranges, 3)).toBe(true);
		expect(isClusterTopologyComplete(ranges, 2)).toBe(false);
	});

	test('rejects incomplete topologies and malformed CLUSTER SLOTS payloads', () => {
		expect(isClusterTopologyComplete([], 3)).toBe(false);
		expect(
			isClusterTopologyComplete(
				[SAMPLE_SLOT_RANGES[0], { ...SAMPLE_SLOT_RANGES[1], start: 5462 }, SAMPLE_SLOT_RANGES[2]],
				3,
			),
		).toBe(false);
		expect(
			isClusterTopologyComplete(
				[SAMPLE_SLOT_RANGES[0], { ...SAMPLE_SLOT_RANGES[1], start: 5460 }, SAMPLE_SLOT_RANGES[2]],
				3,
			),
		).toBe(false);
		expect(
			isClusterTopologyComplete(
				[SAMPLE_SLOT_RANGES[0], SAMPLE_SLOT_RANGES[1], { ...SAMPLE_SLOT_RANGES[2], end: 16382 }],
				3,
			),
		).toBe(false);
		expect(
			isClusterTopologyComplete(
				[
					SAMPLE_SLOT_RANGES[0],
					{ ...SAMPLE_SLOT_RANGES[1], master: SAMPLE_SLOT_RANGES[0].master },
					SAMPLE_SLOT_RANGES[2],
				],
				3,
			),
		).toBe(false);

		expect(() => parseClusterSlots('not-an-array')).toThrow();
		expect(() => parseClusterSlots([[10, 5, ['172.20.0.2', 6379]]])).toThrow();
	});
});

describe('parseMovedError', () => {
	test('parses IPv4, hostname, and IPv6 MOVED redirects and ignores other errors', () => {
		expect(parseMovedError('MOVED 10051 172.20.0.3:6379')).toEqual({
			slot: 10051,
			host: '172.20.0.3',
			port: 6379,
		});
		expect(parseMovedError('MOVED 0 redis-cluster-1:6379')).toEqual({
			slot: 0,
			host: 'redis-cluster-1',
			port: 6379,
		});
		expect(parseMovedError('MOVED 16383 [::1]:6379')).toEqual({
			slot: 16383,
			host: '::1',
			port: 6379,
		});
		expect(parseMovedError('ASK 10051 172.20.0.3:6379')).toBeNull();
		expect(parseMovedError('MOVED 16384 172.20.0.3:6379')).toBeNull();
	});
});
