import type { IDataObject } from 'n8n-workflow';

import { pluck, type QualysApiResponse } from '../transport';

/** The records at the declared path. A path that finds nothing means no records. */
export function extractRecords(body: IDataObject, recordPath: string): IDataObject[] {
	const found = pluck(body, recordPath);
	return Array.isArray(found) ? found : [];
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
