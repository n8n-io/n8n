/**
 * Expands parameter shorthands into the shape that n8n stores.
 *
 * The editor fills these fields when a user builds a node by hand. Builder code
 * may leave them out, so that an agent writes less and cannot get them wrong:
 * - IF, Filter and Switch conditions: `options` and `combinator` are optional,
 *   and `conditions` may be the bare array of conditions.
 * - Edit Fields (Set): `assignments` may be the bare array, and each entry may
 *   leave out `id` and `type`.
 *
 * Values that are already present are never changed.
 */
import isEqual from 'lodash/isEqual';

import { isIfNodeType, isSwitchNodeType } from '../../constants';
import type { IDataObject } from '../../types/base';
import { isPlainObject } from '../../utils/safe-access';

const FILTER_NODE_TYPE = 'n8n-nodes-base.filter';
const SET_NODE_TYPE = 'n8n-nodes-base.set';
const SET_MIN_ASSIGNMENT_VERSION = 3.3;
const SWITCH_MIN_FILTER_VERSION = 3;

/** Operations that compare one value only, so the editor marks them `singleValue`. */
const SINGLE_VALUE_OPERATIONS = new Set([
	'exists',
	'notExists',
	'empty',
	'notEmpty',
	'true',
	'false',
]);

/** The filter version that the editor stores for each node version. */
function filterVersion(type: string, version: number): number {
	const [v4, v3, v2] = isSwitchNodeType(type) ? [3.5, 3.4, 3.2] : [2.4, 2.3, 2.2];
	if (version >= v4) return 4;
	if (version >= v3) return 3;
	if (version >= v2) return 2;
	return 1;
}

/** The filter `options` that the SDK fills in for a node type and version. */
export function defaultFilterOptions(type: string, version: number): IDataObject {
	return {
		caseSensitive: true,
		leftValue: '',
		typeValidation: 'strict',
		version: filterVersion(type, version),
	};
}

function expandCondition(condition: unknown): unknown {
	if (!isPlainObject(condition) || !isPlainObject(condition.operator)) return condition;
	const { operator } = condition;
	if (
		typeof operator.operation !== 'string' ||
		!SINGLE_VALUE_OPERATIONS.has(operator.operation) ||
		'singleValue' in operator ||
		('rightValue' in condition && condition.rightValue !== '' && condition.rightValue !== undefined)
	) {
		return condition;
	}
	return { ...condition, operator: { ...operator, singleValue: true } };
}

function looksLikeConditionList(value: unknown): value is unknown[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((entry) => isPlainObject(entry) && 'operator' in entry)
	);
}

/** Expand a filter value. Returns the input when it is not a current-format filter value. */
function expandFilterValue(value: unknown, type: string, version: number): unknown {
	const filter = looksLikeConditionList(value) ? { conditions: value } : value;
	if (!isPlainObject(filter) || !looksLikeConditionList(filter.conditions)) return value;

	const defaults = defaultFilterOptions(type, version);
	let options = isPlainObject(filter.options) ? filter.options : undefined;
	// The editor always stores `leftValue` and `typeValidation`. Options without both were
	// written by hand, for example `{ caseSensitive: false }`, so the rest is filled in.
	// Stored options stay as they are: a missing `version` there means filter version 1.
	if (options && !('leftValue' in options) && !('typeValidation' in options)) {
		options = { ...defaults, ...options };
	}
	return {
		...filter,
		options: options ?? defaults,
		conditions: filter.conditions.map(expandCondition),
		combinator: filter.combinator ?? 'and',
	};
}

function expandSwitchRules(rules: unknown, type: string, version: number): unknown {
	// Switch v1 and v2 store their rules as `rules.rules`, in another condition format.
	if (!isPlainObject(rules) || version < SWITCH_MIN_FILTER_VERSION) return rules;
	// From v3 on, `rules.rules` is a frequent slip for `rules.values`.
	// A `rules.rules` next to `rules.values` is an existing value, so it stays.
	const renamed = !('values' in rules) && Array.isArray(rules.rules);
	const { rules: misnamed, ...rest } = rules;
	const values = renamed ? misnamed : rules.values;
	if (!Array.isArray(values)) return rules;
	return {
		...(renamed ? rest : rules),
		values: values.map((rule: unknown) =>
			isPlainObject(rule) && 'conditions' in rule
				? { ...rule, conditions: expandFilterValue(rule.conditions, type, version) }
				: rule,
		),
	};
}

function inferAssignmentType(value: unknown): string {
	if (typeof value === 'number') return 'number';
	if (typeof value === 'boolean') return 'boolean';
	if (Array.isArray(value)) return 'array';
	if (isPlainObject(value)) return 'object';
	return 'string';
}

/**
 * The id that the SDK gives an assignment that has none.
 * The id comes from the field name, so that a rebuild of the same code gives the same id.
 *
 * @param name - Field name of the assignment
 * @param index - Position of the assignment in the list
 * @param usedIds - Ids that other assignments of the list have
 */
export function defaultAssignmentId(
	name: string,
	index: number,
	usedIds: ReadonlySet<string>,
): string {
	if (name !== '' && !usedIds.has(name)) return name;
	let suffix = index;
	// A field can also be named like a suffixed id, so check the suffixed id too.
	while (usedIds.has(`${name}-${suffix}`)) suffix++;
	return `${name}-${suffix}`;
}

function hasAssignmentId(entry: unknown): boolean {
	return isPlainObject(entry) && entry.id !== undefined && entry.id !== null && entry.id !== '';
}

function expandAssignments(assignments: unknown): unknown {
	const collection = Array.isArray(assignments) ? { assignments } : assignments;
	if (!isPlainObject(collection) || !Array.isArray(collection.assignments)) return assignments;
	const entries: unknown[] = collection.assignments;
	const usedIds = new Set<string>();
	for (const entry of entries) {
		if (isPlainObject(entry) && typeof entry.id === 'string' && entry.id !== '') {
			usedIds.add(entry.id);
		}
	}
	return {
		...collection,
		assignments: entries.map((entry, index) => {
			if (!isPlainObject(entry) || typeof entry.name !== 'string') return entry;
			let id = entry.id;
			if (!hasAssignmentId(entry)) {
				const generated = defaultAssignmentId(entry.name, index, usedIds);
				usedIds.add(generated);
				id = generated;
			}
			return { ...entry, id, type: entry.type ?? inferAssignmentType(entry.value) };
		}),
	};
}

/**
 * Expand the shorthands in the parameters of one node.
 * Returns the input when the node type has no shorthands.
 */
export function expandParameterShorthands(
	type: string,
	version: number,
	parameters: IDataObject,
): IDataObject {
	if ((isIfNodeType(type) || type === FILTER_NODE_TYPE) && 'conditions' in parameters) {
		return {
			...parameters,
			conditions: expandFilterValue(parameters.conditions, type, version),
		} as IDataObject;
	}

	if (isSwitchNodeType(type) && 'rules' in parameters) {
		return {
			...parameters,
			rules: expandSwitchRules(parameters.rules, type, version),
		} as IDataObject;
	}

	if (
		type === SET_NODE_TYPE &&
		version >= SET_MIN_ASSIGNMENT_VERSION &&
		'assignments' in parameters
	) {
		return { ...parameters, assignments: expandAssignments(parameters.assignments) } as IDataObject;
	}

	return parameters;
}

/** A value in a parameters object. */
type ParameterValue = IDataObject[string];

function collapseCondition(condition: unknown): unknown {
	if (!isPlainObject(condition) || !isPlainObject(condition.operator)) return condition;
	if (condition.operator.singleValue !== true) return condition;
	const { singleValue: _singleValue, ...operator } = condition.operator;
	const collapsed = { ...condition, operator };
	return isEqual(expandCondition(collapsed), condition) ? collapsed : condition;
}

function collapseFilterValue<T>(
	value: T,
	type: string,
	version: number,
): T | unknown[] | Record<string, unknown> {
	if (!isPlainObject(value) || !looksLikeConditionList(value.conditions)) return value;
	const conditions = value.conditions.map(collapseCondition);
	const dropOptions = isEqual(value.options, defaultFilterOptions(type, version));
	const dropCombinator = value.combinator === 'and';
	const filter: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) {
		if ((key === 'options' && dropOptions) || (key === 'combinator' && dropCombinator)) continue;
		filter[key] = key === 'conditions' ? conditions : entry;
	}
	return Object.keys(filter).length === 1 ? conditions : filter;
}

function collapseSwitchRules(rules: ParameterValue, type: string, version: number): ParameterValue {
	if (!isPlainObject(rules) || !Array.isArray(rules.values)) return rules;
	const values: unknown[] = rules.values;
	return {
		...rules,
		values: values.map((rule) =>
			isPlainObject(rule) && 'conditions' in rule
				? { ...rule, conditions: collapseFilterValue(rule.conditions, type, version) }
				: rule,
		),
	};
}

function collapseAssignments(assignments: ParameterValue): ParameterValue {
	if (!isPlainObject(assignments) || !Array.isArray(assignments.assignments)) return assignments;
	const entries: unknown[] = assignments.assignments;
	const idOf = (entry: unknown) =>
		isPlainObject(entry) && typeof entry.id === 'string' && entry.id !== '' ? entry.id : undefined;

	// Go from the last entry to the first. When the expansion gives an id to an
	// entry, it knows the ids of all earlier entries and the kept ids of later ones.
	const keptLaterIds = new Set<string>();
	const collapsed = new Array<unknown>(entries.length);
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry: unknown = entries[index];
		const id = idOf(entry);
		if (!isPlainObject(entry) || typeof entry.name !== 'string') {
			collapsed[index] = entry;
			if (id !== undefined) keptLaterIds.add(id);
			continue;
		}
		const usedIds = new Set(keptLaterIds);
		for (const earlier of entries.slice(0, index)) {
			const earlierId = idOf(earlier);
			if (earlierId !== undefined) usedIds.add(earlierId);
		}
		const dropId = id !== undefined && id === defaultAssignmentId(entry.name, index, usedIds);
		if (id !== undefined && !dropId) keptLaterIds.add(id);
		const inferredType = inferAssignmentType(entry.value);
		const shortEntry: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(entry)) {
			if ((key === 'id' && dropId) || (key === 'type' && value === inferredType)) continue;
			shortEntry[key] = value;
		}
		collapsed[index] = shortEntry;
	}
	return Object.keys(assignments).length === 1
		? collapsed
		: { ...assignments, assignments: collapsed };
}

/**
 * The inverse of `expandParameterShorthands`: remove the fields that the
 * expansion fills in again. The code generator uses it to write shorter code.
 *
 * The result always expands to the same parameters as the input does. When
 * that is not sure, the function returns the input.
 */
export function collapseParameterShorthands(
	type: string,
	version: number,
	parameters: IDataObject,
): IDataObject {
	let collapsed: IDataObject = parameters;
	if ((isIfNodeType(type) || type === FILTER_NODE_TYPE) && 'conditions' in parameters) {
		collapsed = {
			...parameters,
			conditions: collapseFilterValue(parameters.conditions, type, version),
		};
	} else if (
		isSwitchNodeType(type) &&
		version >= SWITCH_MIN_FILTER_VERSION &&
		'rules' in parameters
	) {
		collapsed = { ...parameters, rules: collapseSwitchRules(parameters.rules, type, version) };
	} else if (
		type === SET_NODE_TYPE &&
		version >= SET_MIN_ASSIGNMENT_VERSION &&
		'assignments' in parameters
	) {
		collapsed = { ...parameters, assignments: collapseAssignments(parameters.assignments) };
	}
	if (collapsed === parameters) return parameters;

	// The expansion decides what is correct. Keep the input when the collapsed
	// form does not expand to the same parameters.
	const reExpanded = expandParameterShorthands(type, version, collapsed);
	const expected = expandParameterShorthands(type, version, parameters);
	return isEqual(reExpanded, expected) ? collapsed : parameters;
}
