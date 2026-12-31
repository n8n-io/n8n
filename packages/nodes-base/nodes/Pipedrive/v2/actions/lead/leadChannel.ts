import type { IDataObject, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

/**
 * Pipedrive expects the source channel as the numeric option ID. A channel set by an
 * expression arrives as a string, and a field that was added but left empty arrives
 * as "". Converts the first to a number and leaves the key out for the second.
 */
export function normalizeLeadChannel(node: INode, body: IDataObject, itemIndex: number): void {
	if (!('channel' in body)) return;

	const channel = body.channel;
	if (channel === undefined || channel === null || String(channel).trim() === '') {
		delete body.channel;
		return;
	}

	const channelId = typeof channel === 'number' ? channel : Number(String(channel).trim());
	if (!Number.isInteger(channelId) || channelId <= 0) {
		throw new NodeOperationError(
			node,
			`Source Channel must be a channel ID (a whole number), got "${String(channel)}"`,
			{ itemIndex },
		);
	}

	body.channel = channelId;
}
