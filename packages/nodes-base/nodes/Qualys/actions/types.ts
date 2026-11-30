/** The Qualys API an operation calls. Only the VMDR platform API (`fo`) for now. */
export type QualysPlane = 'fo';

/**
 * Resources group endpoints by what the data is. The operation names the
 * specific record, so `VMDR > List Detections` reads as a sentence instead of
 * needing one resource per endpoint.
 */
export type QualysResource = 'vmdr';

/** What the router does with a response, independent of which record it is. */
export type QualysOperationKind = 'list';

export type QualysOutputMode = 'items' | 'raw';

export type QualysItemGranularity = 'detection' | 'host';
