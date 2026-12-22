import { operationsWhere } from '../resources';

/**
 * Which operations each block of parameters belongs to.
 *
 * Operation values are globally unique, so `displayOptions` can key on the
 * operation alone and never has to restate the resource. Deriving these lists
 * from the endpoint table is what stops the UI and the router from drifting
 * apart as endpoints are added.
 */
export const LIST_OPS = operationsWhere((operation) => operation.kind === 'list');
export const TRUNCATABLE_OPS = operationsWhere((operation) => operation.truncatable);

/** Operations whose Additional Fields collection is the named node property. */
export const usingOptions = (property: string): string[] =>
	operationsWhere((operation) => operation.optionsProperty === property);
