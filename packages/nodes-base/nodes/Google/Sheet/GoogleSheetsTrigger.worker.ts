// Runs XLSX decoding and sheet conversion off the main event loop so large
// revisions cannot stall health checks and can be terminated if they exceed
// the poll time budget.

import { parentPort, workerData } from 'node:worker_threads';

import { sheetBinaryToArrayOfArrays } from './GoogleSheetsTrigger.xlsx';

export interface RevisionWorkerData {
	data: ArrayBuffer;
	sheetName: string;
	range: string | undefined;
}

export interface RevisionWorkerError {
	message: string;
}

export type RevisionWorkerResponse =
	| { ok: true; rows: string[][] | undefined }
	| { ok: false; error: RevisionWorkerError };

const { data, sheetName, range } = workerData as RevisionWorkerData;

try {
	const rows = sheetBinaryToArrayOfArrays(Buffer.from(data), sheetName, range);
	parentPort?.postMessage({ ok: true, rows } satisfies RevisionWorkerResponse);
} catch (error: unknown) {
	parentPort?.postMessage({
		ok: false,
		error: {
			message: error instanceof Error ? error.message : String(error),
		},
	} satisfies RevisionWorkerResponse);
}
