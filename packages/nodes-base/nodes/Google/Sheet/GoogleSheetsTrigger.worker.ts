import { parentPort, workerData } from 'node:worker_threads';

import { sheetBinaryToArrayOfArrays } from './GoogleSheetsTrigger.xlsx';

// Runs XLSX decoding and sheet conversion off the main event loop so large
// revisions cannot stall health checks and can be terminated if they exceed
// the poll time budget.
export interface RevisionWorkerData {
	data: Uint8Array;
	sheetName: string;
	range: string | undefined;
}

export interface RevisionWorkerError {
	message: string;
}

export type RevisionWorkerResponse =
	| { ok: true; rows: string[][] }
	| { ok: false; error: RevisionWorkerError };

const { data, sheetName, range } = workerData as RevisionWorkerData;

try {
	const buffer = Buffer.isBuffer(data)
		? data
		: Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	const rows = sheetBinaryToArrayOfArrays(buffer, sheetName, range);
	parentPort?.postMessage({ ok: true, rows } satisfies RevisionWorkerResponse);
} catch (error: unknown) {
	parentPort?.postMessage({
		ok: false,
		error: {
			message: error instanceof Error ? error.message : String(error),
		},
	} satisfies RevisionWorkerResponse);
}
