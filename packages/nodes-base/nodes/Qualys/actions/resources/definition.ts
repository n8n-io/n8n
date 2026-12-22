/**
 * The vocabulary every resource folder speaks.
 *
 * An operation is a data record, not code: it names the endpoint, how the
 * response is shaped, and which UI parameters it shows. The router and the
 * parameter builder both read these fields instead of branching on the resource
 * name, which is what keeps the menus and the requests from drifting apart.
 *
 * Endpoint versions in the resource tables are pinned to the only ones Qualys
 * still marks Active. Host List and Host List Detection 2.0-4.0 reached
 * End-of-Support in December 2025.
 */
import type { QualysOperationKind, QualysPlane } from '../types';

export type OperationDefinition = {
	/** Menu entry. Operation values are globally unique, so `displayOptions` can key on them alone. */
	name: string;
	/** Shown in n8n's action picker; distinct per operation. */
	action: string;
	description: string;
	/** What the router does with the response. */
	kind: QualysOperationKind;

	plane: QualysPlane;
	endpoint: string;
	method: 'GET' | 'POST';
	/** Dotted path to the record array in the parsed response. */
	recordPath?: string;
	/** Response is XML rather than JSON. */
	xml?: boolean;
	/** `action=list` and friends, required on the platform plane. */
	apiAction?: string;
	/** Node property holding this operation's Additional Fields collection, if it has one. */
	optionsProperty?: string;
	/** Batch size is controlled by `truncation_limit`. */
	truncatable?: boolean;
};

export type ResourceDefinition = {
	name: string;
	description: string;
	operations: Record<string, OperationDefinition>;
};

/** A list operation, which is nearly all of them: `GET` returning a record array. */
export const list = (
	over: Omit<OperationDefinition, 'kind' | 'method'> & { method?: 'GET' | 'POST' },
) => ({ kind: 'list', method: 'GET', ...over }) as OperationDefinition;
