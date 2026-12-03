/**
 * Plane selection.
 *
 * Resources are the UI grouping; planes are the transport grouping. This
 * module is the only place that maps a plane to its pager. The VMDR platform
 * API (`fo`) is the only plane today.
 */
import type { IExecuteFunctions } from 'n8n-workflow';

import type { Operation } from '../resources';
import type { Pager } from '../shared/paging';

export type { Pager, PagedRequest } from '../shared/paging';
import { foPager } from './fo';

export { buildFoParameters, validateFoParameters } from './fo';

export function createPager(
	this: IExecuteFunctions,
	definition: Operation,
	itemIndex: number,
): Pager {
	return foPager.call(this, definition, itemIndex);
}
