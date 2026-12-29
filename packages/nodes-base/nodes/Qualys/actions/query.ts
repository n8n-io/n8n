import { NodeOperationError, type IDataObject, type IExecuteFunctions } from 'n8n-workflow';

import type { OPERATIONS } from './operations';

const DEFAULT_BATCH_SIZE = 1000;

/**
 * Turn the Additional Fields into query parameters. Empty values are dropped so
 * that an untouched field does not narrow the result set.
 */
export function buildParameters({ extraParameters, ...fields }: IDataObject): IDataObject {
	const qs: IDataObject = {};

	for (const [key, value] of Object.entries(fields)) {
		if (value === undefined || value === null || value === '') {
			continue;
		}
		qs[key] = typeof value === 'boolean' ? Number(value) : value;
	}

	const extras = (extraParameters as IDataObject | undefined)?.extraParameters;
	for (const { name, value } of (extras ?? []) as IDataObject[]) {
		const key = String(name ?? '').trim();
		if (key) {
			qs[key] = String(value ?? '');
		}
	}

	return qs;
}

/**
 * The records to ask for in one request. Every host gives at least one item, so
 * a request never needs more hosts than Limit. A Batch Size of 0 means no limit.
 */
export function resolveBatchSize(batchSize: number, limit: number): number {
	const requested = Number.isFinite(batchSize) ? Math.max(0, batchSize) : DEFAULT_BATCH_SIZE;
	if (!Number.isFinite(limit)) {
		return requested;
	}
	return requested === 0 ? limit : Math.min(requested, limit);
}

/** Parameter pairs Qualys refuses to accept together. */
const MUTUALLY_EXCLUSIVE: Array<[string, string]> = [
	['ag_ids', 'ag_titles'],
	['detection_updated_since', 'max_days_since_detection_updated'],
	['detection_last_tested_since', 'detection_last_tested_since_days'],
	['detection_last_tested_before', 'detection_last_tested_before_days'],
	['vm_scan_since', 'max_days_since_last_vm_scan'],
	['no_vm_scan_since', 'max_days_since_last_vm_scan'],
	['arf_filter_keys', 'arf_kernel_filter'],
	['include_search_list_ids', 'include_search_list_titles'],
	['exclude_search_list_ids', 'exclude_search_list_titles'],
];

const SEARCH_LIST_PARAMS = [
	'include_search_list_ids',
	'include_search_list_titles',
	'exclude_search_list_ids',
	'exclude_search_list_titles',
];

const HOST_TARGET_PARAMS = ['ids', 'ips', 'ag_ids', 'ag_titles', 'id_min', 'id_max'];

/** Score ranges, each gated behind the toggle that makes the score available. */
const SCORE_RANGES: Array<[string, string, string]> = [
	['qds_min', 'qds_max', 'show_qds'],
	['trurisk_min', 'trurisk_max', 'show_trurisk'],
];

type Predicate = (key: string) => boolean;

function findExclusiveClash(has: Predicate): string | undefined {
	for (const [first, second] of MUTUALLY_EXCLUSIVE) {
		if (has(first) && has(second)) {
			return `Qualys does not accept "${first}" and "${second}" in the same request.`;
		}
	}

	return undefined;
}

function findTargetClash(has: Predicate): string | undefined {
	if (SEARCH_LIST_PARAMS.some(has) && (has('qids') || has('severities'))) {
		return 'Search list parameters cannot be combined with "qids" or "severities".';
	}

	if (has('ipv6') && HOST_TARGET_PARAMS.some(has)) {
		return 'When "ipv6" is used, no other host target parameter is accepted.';
	}

	return undefined;
}

function findRangeProblem(qs: IDataObject, has: Predicate): string | undefined {
	for (const [min, max, toggle] of SCORE_RANGES) {
		if ((has(min) || has(max)) && !has(toggle)) {
			return `"${min}"/"${max}" require "${toggle}" to be enabled.`;
		}

		if (has(min) && has(max) && Number(qs[min]) >= Number(qs[max])) {
			return `"${min}" must be lower than "${max}".`;
		}
	}

	return undefined;
}

/**
 * Qualys rejects several parameter combinations with an opaque 400. Catching
 * them here turns that into an actionable message.
 */
export function validateParameters(qs: IDataObject): string | undefined {
	const has: Predicate = (key) =>
		qs[key] !== undefined && qs[key] !== null && qs[key] !== '' && qs[key] !== 0;

	return findExclusiveClash(has) ?? findTargetClash(has) ?? findRangeProblem(qs, has);
}

/** Query parameters for the first request. Later requests follow the link from Qualys. */
export function buildQuery(
	this: IExecuteFunctions,
	operation: (typeof OPERATIONS)[string],
	limit: number,
	itemIndex: number,
): IDataObject {
	const fields = this.getNodeParameter(operation.optionsProperty, itemIndex, {}) as IDataObject;
	const qs: IDataObject = { ...buildParameters(fields), action: 'list' };

	if (operation.truncatable) {
		const batchSize = this.getNodeParameter('truncationLimit', itemIndex, DEFAULT_BATCH_SIZE);
		qs.truncation_limit = resolveBatchSize(Number(batchSize), limit);
	}

	const problem = validateParameters(qs);
	if (problem) {
		throw new NodeOperationError(this.getNode(), problem, { itemIndex });
	}

	return qs;
}
