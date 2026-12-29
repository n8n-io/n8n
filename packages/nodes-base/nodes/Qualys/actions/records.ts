import type { IDataObject } from 'n8n-workflow';

import type { Operation } from './operations';
import { pluck, type QualysApiResponse } from '../transport';

/** The records at the declared path. A path that finds nothing means no records. */
export function extractRecords(
	body: IDataObject,
	{ recordPath, idSetPath }: Pick<Operation, 'recordPath' | 'idSetPath'>,
): IDataObject[] {
	const found = pluck(body, recordPath);
	if (Array.isArray(found)) {
		return found;
	}
	return idSetPath ? expandIdSet(pluck(body, idSetPath)) : [];
}

/** Qualys sends consecutive IDs as a range, such as `190-400`. Emit one record per ID. */
function expandIdSet(idSet: unknown): IDataObject[] {
	const ids = [pluck(idSet, 'ID') ?? []].flat().map(Number);

	for (const range of [pluck(idSet, 'ID_RANGE') ?? []].flat()) {
		const [first, last] = String(range).split('-').map(Number);
		for (let id = first; id <= last; id++) {
			ids.push(id);
		}
	}

	return ids.sort((a, b) => a - b).map((ID) => ({ ID }));
}

/**
 * A detection response nests detections under each host. Emit one record per
 * detection with the host fields. A host without detections stays one record.
 */
export function flattenDetections(hosts: IDataObject[]): IDataObject[] {
	return hosts.flatMap(({ DETECTION_LIST, ...host }) => {
		const detections = pluck(DETECTION_LIST, 'DETECTION');
		return Array.isArray(detections) && detections.length > 0
			? detections.map((detection: IDataObject) => ({ ...host, ...detection }))
			: [host];
	});
}

export function buildMetadata(
	{ headers, statusCode }: QualysApiResponse,
	endpoint: string,
	batch: number,
): IDataObject {
	const readNumber = (name: string) => {
		const value = Number.parseInt(String(headers[name]), 10);
		return Number.isNaN(value) ? undefined : value;
	};

	return {
		endpoint,
		batch,
		statusCode,
		rateLimit: {
			remaining: readNumber('x-ratelimit-remaining'),
			limit: readNumber('x-ratelimit-limit'),
			windowSec: readNumber('x-ratelimit-window-sec'),
			toWaitSec: readNumber('x-ratelimit-towait-sec'),
		},
	};
}
