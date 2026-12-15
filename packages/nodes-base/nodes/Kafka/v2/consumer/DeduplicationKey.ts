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

export function buildDeduplicationKey(
	scope: DeduplicationScope,
	message: KafkaMessageCoordinates,
): string {
	return [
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
