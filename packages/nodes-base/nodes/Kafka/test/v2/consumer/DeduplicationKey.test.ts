import {
	buildDeduplicationKey,
	type DeduplicationScope,
	type KafkaMessageCoordinates,
} from '../../../v2/consumer/DeduplicationKey';

const scope: DeduplicationScope = {
	workflowId: 'wf1',
	nodeId: 'node-1',
	groupId: 'orders-group',
};

const message: KafkaMessageCoordinates = {
	topic: 'orders',
	partition: 3,
	offset: '42',
	timestamp: '1700000000000',
};

describe('buildDeduplicationKey', () => {
	it('joins the versioned scope and message coordinates', () => {
		expect(buildDeduplicationKey(scope, message)).toBe(
			't1:wf1:node-1:kafka:orders-group:orders:3:42:1700000000000',
		);
	});

	it.each([
		[
			'group and topic',
			{ ...scope, groupId: 'g:1' },
			{ ...message, topic: 'a/b c%' },
			't1:wf1:node-1:kafka:g%3A1:a%2Fb%20c%25:3:42:1700000000000',
		],
		[
			'workflow and node ids',
			{ ...scope, workflowId: 'w:1/x', nodeId: 'n:2/y' },
			message,
			't1:w%3A1%2Fx:n%3A2%2Fy:kafka:orders-group:orders:3:42:1700000000000',
		],
		[
			'non-ascii characters',
			scope,
			{ ...message, topic: 'tö' },
			't1:wf1:node-1:kafka:orders-group:t%C3%B6:3:42:1700000000000',
		],
	])('encodes reserved characters in the %s', (_label, keyScope, keyMessage, expected) => {
		expect(buildDeduplicationKey(keyScope, keyMessage)).toBe(expected);
	});

	it('keeps partition 0 and offset "0"', () => {
		expect(buildDeduplicationKey(scope, { ...message, partition: 0, offset: '0' })).toBe(
			't1:wf1:node-1:kafka:orders-group:orders:0:0:1700000000000',
		);
	});

	it('returns a long key whole', () => {
		const topic = 'x'.repeat(300);

		const key = buildDeduplicationKey(scope, { ...message, topic });

		expect(key).toBe(`t1:wf1:node-1:kafka:orders-group:${topic}:3:42:1700000000000`);
	});
});
