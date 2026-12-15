export interface DeduplicationScope {
	workflowId: string;
	nodeId: string;
	groupId: string;
}

export interface KafkaMessageCoordinates {
	topic: string;
	partition: number;
	offset: string;
	timestamp: string;
}

/** Builds the key that identifies one message. */
export function buildDeduplicationKey(
	scope: DeduplicationScope,
	message: KafkaMessageCoordinates,
): string {
	// Long keys are passed whole: the store shortens them.
	return [
		// Node versions share the keys, so a format change needs a new prefix (`t2`).
		't1',
		encodeURIComponent(scope.workflowId),
		encodeURIComponent(scope.nodeId),
		'kafka',
		encodeURIComponent(scope.groupId),
		encodeURIComponent(message.topic),
		encodeURIComponent(String(message.partition)),
		encodeURIComponent(message.offset),
		encodeURIComponent(message.timestamp),
	].join(':');
}
