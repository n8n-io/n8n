import cloneDeep from 'lodash/cloneDeep';
import difference from 'lodash/difference';
import get from 'lodash/get';
import intersection from 'lodash/intersection';
import isEmpty from 'lodash/isEmpty';
import set from 'lodash/set';
import toPath from 'lodash/toPath';
import union from 'lodash/union';
import unset from 'lodash/unset';
import type { IDataObject, INodeExecutionData } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { fuzzyCompare, preparePairedItemDataArray } from '@utils/utilities';

type PairToMatch = {
	field1: string;
	field2: string;
};

type EntryMatches = {
	entry: INodeExecutionData;
	matches: INodeExecutionData[];
};

type CompareFunction = <T, U>(a: T, b: U) => boolean;

const processNullishValueFunction = (version: number) => {
	if (version >= 2) {
		return <T>(value: T) => (value === undefined ? null : value);
	}
	return <T>(value: T) => value || null;
};

const getField = (item: IDataObject, key: string) =>
	Object.hasOwn(item, key) ? item[key] : undefined;

const PATH_SYNTAX = /\.|\[(?:[^[\]]*|(["'])(?:(?!\1)[^\\]|\\.)*?\1)\]/;

const isIndexKey = (key: string) =>
	/^(?:0|[1-9]\d*)$/.test(key) && Number(key) < Number.MAX_SAFE_INTEGER;

function resolveSkipPaths(item: IDataObject, skipFields: string[], removeInOrder: boolean) {
	const removedKeys = new Set<string>();

	return skipFields.map((field) => {
		const isKey =
			!PATH_SYNTAX.test(field) || (!removedKeys.has(field) && Object.hasOwn(item, field));
		const path = isKey ? [field] : toPath(field);

		if (removeInOrder && path.length === 1) removedKeys.add(path[0]);
		return path;
	});
}

function getOwnValue(value: unknown, path: string[]) {
	let current = value;

	for (const segment of path) {
		if (typeof current !== 'object' || current === null || !Object.hasOwn(current, segment)) {
			return undefined;
		}
		current = get(current, [segment]);
	}

	return current;
}

function unsetOwnPath(value: unknown, path: string[]) {
	const parent = getOwnValue(value, path.slice(0, -1));

	if (
		typeof parent === 'object' &&
		parent !== null &&
		Object.getOwnPropertyDescriptor(parent, path[path.length - 1])?.configurable
	) {
		unset(value, path);
	}
}

function defineOwnValue(target: object, key: string, value: unknown) {
	Object.defineProperty(target, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function setOwnPath(target: object, path: string[], value: unknown) {
	let parent = target;

	for (const [index, key] of path.entries()) {
		if (key === '__proto__' || (Array.isArray(parent) && key === 'length')) return;

		if (index === path.length - 1) {
			defineOwnValue(parent, key, value);
			return;
		}

		const current: unknown = Object.hasOwn(parent, key) ? Reflect.get(parent, key) : undefined;
		let next = typeof current === 'object' && current !== null ? current : undefined;
		if (!next) {
			next = isIndexKey(path[index + 1]) ? [] : {};
			defineOwnValue(parent, key, next);
		}
		parent = next;
	}
}

type SkipResult = { paths: string[][]; compared: IDataObject };

function applySkipFields(
	item: IDataObject,
	skipFields: string[],
	removeInOrder: boolean,
): SkipResult {
	const paths = resolveSkipPaths(item, skipFields, removeInOrder);
	const compared = paths.some((path) => path.length > 1) ? cloneDeep(item) : { ...item };

	for (const path of paths) {
		unsetOwnPath(compared, path);
	}

	return { paths, compared };
}

const getRemovedKeys = (item: IDataObject, compared: IDataObject) =>
	Object.keys(item).filter((key) => !Object.hasOwn(compared, key));

function getNestedPaths(paths: string[][], key: string) {
	return paths.flatMap((path) => (path.length > 1 && path[0] === key ? [path.slice(1)] : []));
}

function getSkippedValues(value: unknown, kept: unknown, paths: string[][]) {
	const skipped: IDataObject = {};

	for (const path of paths) {
		setOwnPath(skipped, path, undefined);
	}

	for (const path of paths) {
		const skippedValue = getOwnValue(value, path);
		if (skippedValue !== undefined && getOwnValue(kept, path) === undefined) {
			setOwnPath(skipped, path, cloneDeep(skippedValue));
		}
	}

	return skipped;
}

function compareItems(
	item1: INodeExecutionData,
	item2: INodeExecutionData,
	fieldsToMatch: PairToMatch[],
	options: IDataObject,
	skipFields: string[],
	isEntriesEqual: CompareFunction,
	skip1: SkipResult,
	skip2: SkipResult,
) {
	const keys = {} as IDataObject;
	fieldsToMatch.forEach((field) => {
		defineOwnValue(keys, field.field1, getField(item1.json, field.field1));
	});

	const keys1 = Object.keys(item1.json);
	const keys2 = Object.keys(item2.json);
	const allUniqueKeys = union(keys1, keys2);

	let keysToCompare;
	if (options.fuzzyCompare && (options.nodeVersion as number) >= 2.1) {
		keysToCompare = allUniqueKeys;
	} else {
		keysToCompare = intersection(keys1, keys2);
	}

	const same = keysToCompare.reduce((acc, key) => {
		if (isEntriesEqual(getField(item1.json, key), getField(item2.json, key))) {
			defineOwnValue(acc, key, getField(item1.json, key));
		}
		return acc;
	}, {} as IDataObject);

	const sameKeys = Object.keys(same);
	const differentKeys = difference(allUniqueKeys, sameKeys);

	const different: IDataObject = {};
	const skipped: IDataObject = {};

	const reportNestedSkips = (options.nodeVersion as number) >= 2.1 && !options.disableDotNotation;
	const skippedKeys = new Set([
		...getRemovedKeys(item1.json, skip1.compared),
		...getRemovedKeys(item2.json, skip2.compared),
	]);

	differentKeys.forEach((key, i) => {
		const processNullishValue = processNullishValueFunction(options.nodeVersion as number);

		switch (options.resolve) {
			case 'preferInput1':
				defineOwnValue(different, key, processNullishValue(getField(item1.json, key)));
				break;
			case 'preferInput2':
				defineOwnValue(different, key, processNullishValue(getField(item2.json, key)));
				break;
			default:
				const input1 = processNullishValue(getField(item1.json, key));
				const input2 = processNullishValue(getField(item2.json, key));

				let [firstInputName, secondInputName] = ['input1', 'input2'];
				if ((options.nodeVersion as number) >= 2) {
					[firstInputName, secondInputName] = ['inputA', 'inputB'];
				}

				if (reportNestedSkips && !skippedKeys.has(key)) {
					const paths1 = getNestedPaths(skip1.paths, key);
					const paths2 = getNestedPaths(skip2.paths, key);
					const hasDotNotationPath = (paths: string[][]) =>
						paths.some(
							(path, index) =>
								path.length > 1 &&
								path[0] === key &&
								skipFields[index].startsWith(key) &&
								skipFields[index].includes('.'),
						);

					if (
						(typeof input1 !== 'object' && hasDotNotationPath(skip1.paths)) ||
						(typeof input2 !== 'object' && hasDotNotationPath(skip2.paths))
					) {
						throw new UserError(
							`The field \'${key}\' in item ${i} is not an object. It is not possible to use dot notation.`,
							{ level: 'warning' },
						);
					}

					const kept1 = cloneDeep(processNullishValue(getField(skip1.compared, key)));
					const kept2 = cloneDeep(processNullishValue(getField(skip2.compared, key)));

					if (paths1.length || paths2.length) {
						defineOwnValue(skipped, key, {
							[firstInputName]: getSkippedValues(input1, kept1, paths1),
							[secondInputName]: getSkippedValues(input2, kept2, paths2),
						});
					}

					defineOwnValue(different, key, { [firstInputName]: kept1, [secondInputName]: kept2 });
				} else if (reportNestedSkips || skipFields.includes(key)) {
					defineOwnValue(skipped, key, { [firstInputName]: input1, [secondInputName]: input2 });
				} else {
					defineOwnValue(different, key, { [firstInputName]: input1, [secondInputName]: input2 });
				}
		}
	});

	return {
		json: { keys, same, different, ...(!isEmpty(skipped) && { skipped }) },
		pairedItem: [
			...preparePairedItemDataArray(item1.pairedItem),
			...preparePairedItemDataArray(item2.pairedItem),
		],
	} as INodeExecutionData;
}

function combineItems(
	item1: INodeExecutionData,
	item2: INodeExecutionData,
	prefer: string,
	except: string,
	disableDotNotation: boolean,
) {
	let exceptFields: string[];
	const [entry, match] = prefer === 'input1' ? [item1, item2] : [item2, item1];

	if (except && Array.isArray(except) && except.length) {
		exceptFields = except;
	} else {
		exceptFields = except ? except.split(',').map((field) => field.trim()) : [];
	}

	exceptFields.forEach((field) => {
		if (disableDotNotation) {
			entry.json[field] = match.json[field];
		} else {
			const value = get(match.json, field) ?? null;
			set(entry, ['json', field], value);
		}
	});

	return entry;
}

function findAllMatches(
	data: INodeExecutionData[],
	lookup: IDataObject,
	disableDotNotation: boolean,
	isEntriesEqual: CompareFunction,
) {
	return data.reduce((acc, entry2, i) => {
		if (entry2 === undefined) return acc;

		for (const key of Object.keys(lookup)) {
			const excpectedValue = lookup[key];
			let entry2FieldValue;

			if (disableDotNotation) {
				entry2FieldValue = entry2.json[key];
			} else {
				entry2FieldValue = get(entry2.json, key);
			}

			if (!isEntriesEqual(excpectedValue, entry2FieldValue)) {
				return acc;
			}
		}

		return acc.concat({
			entry: entry2,
			index: i,
		});
	}, [] as IDataObject[]);
}

function findFirstMatch(
	data: INodeExecutionData[],
	lookup: IDataObject,
	disableDotNotation: boolean,
	isEntriesEqual: CompareFunction,
) {
	const index = data.findIndex((entry2) => {
		if (entry2 === undefined) return false;

		for (const key of Object.keys(lookup)) {
			const excpectedValue = lookup[key];
			let entry2FieldValue;

			if (disableDotNotation) {
				entry2FieldValue = entry2.json[key];
			} else {
				entry2FieldValue = get(entry2.json, key);
			}

			if (!isEntriesEqual(excpectedValue, entry2FieldValue)) {
				return false;
			}
		}

		return true;
	});
	if (index === -1) return [];

	return [{ entry: data[index], index }];
}

export function findMatches(
	input1: INodeExecutionData[],
	input2: INodeExecutionData[],
	fieldsToMatch: PairToMatch[],
	options: IDataObject,
) {
	const data1 = [...input1];
	const data2 = [...input2];

	const isEntriesEqual = fuzzyCompare(
		options.fuzzyCompare as boolean,
		options.nodeVersion as number,
	);
	const disableDotNotation = (options.disableDotNotation as boolean) || false;
	const multipleMatches = (options.multipleMatches as string) || 'first';
	const skipFields = ((options.skipFields as string) || '').split(',').map((field) => field.trim());

	if (disableDotNotation && skipFields.some((field) => field.includes('.'))) {
		const fieldToSkip = skipFields.find((field) => field.includes('.'));
		const msg = `Dot notation is disabled, but field to skip comparing '${fieldToSkip}' contains dot`;
		throw new UserError(msg, { level: 'warning' });
	}

	const filteredData = {
		matched: [] as EntryMatches[],
		unmatched1: [] as INodeExecutionData[],
		unmatched2: [] as INodeExecutionData[],
	};

	const matchedInInput2 = new Set<number>();

	matchesLoop: for (const entry of data1) {
		const lookup: IDataObject = {};

		fieldsToMatch.forEach((matchCase) => {
			let valueToCompare;
			if (disableDotNotation) {
				valueToCompare = entry.json[matchCase.field1];
			} else {
				valueToCompare = get(entry.json, matchCase.field1);
			}
			lookup[matchCase.field2] = valueToCompare;
		});

		for (const fieldValue of Object.values(lookup)) {
			if (fieldValue === undefined) {
				filteredData.unmatched1.push(entry);
				continue matchesLoop;
			}
		}

		const foundedMatches =
			multipleMatches === 'all'
				? findAllMatches(data2, lookup, disableDotNotation, isEntriesEqual)
				: findFirstMatch(data2, lookup, disableDotNotation, isEntriesEqual);

		const matches = foundedMatches.map((match) => match.entry) as INodeExecutionData[];
		foundedMatches.map((match) => matchedInInput2.add(match.index as number));

		if (matches.length) {
			filteredData.matched.push({ entry, matches });
		} else {
			filteredData.unmatched1.push(entry);
		}
	}

	data2.forEach((entry, i) => {
		if (!matchedInInput2.has(i)) {
			filteredData.unmatched2.push(entry);
		}
	});

	const same: INodeExecutionData[] = [];
	const different: INodeExecutionData[] = [];

	const removeInOrder = !disableDotNotation && skipFields.some((field) => field.includes('.'));

	filteredData.matched.forEach((entryMatches) => {
		let entryCopy: INodeExecutionData | undefined;

		entryMatches.matches.forEach((match) => {
			const skip1 = applySkipFields(entryMatches.entry.json, skipFields, removeInOrder);
			const entryFromInput1 = skip1.compared;
			const skip2 = applySkipFields(match.json, skipFields, removeInOrder);
			const entryFromInput2 = skip2.compared;

			let isItemsEqual = true;
			if (options.fuzzyCompare) {
				for (const key of Object.keys(entryFromInput1)) {
					if (!isEntriesEqual(entryFromInput1[key], getField(entryFromInput2, key))) {
						isItemsEqual = false;
						break;
					}
				}
			} else {
				isItemsEqual = isEntriesEqual(entryFromInput1, entryFromInput2);
			}

			if (isItemsEqual) {
				if (!entryCopy) {
					if (options.fuzzyCompare && options.resolve === 'preferInput2') {
						entryCopy = match;
					} else {
						entryCopy = entryMatches.entry;
					}
				}
			} else {
				switch (options.resolve) {
					case 'preferInput1':
						different.push(entryMatches.entry);
						break;
					case 'preferInput2':
						different.push(match);
						break;
					case 'mix':
						different.push(
							combineItems(
								entryMatches.entry,
								match,
								options.preferWhenMix as string,
								options.exceptWhenMix as string,
								disableDotNotation,
							),
						);
						break;
					default:
						different.push(
							compareItems(
								entryMatches.entry,
								match,
								fieldsToMatch,
								options,
								skipFields,
								isEntriesEqual,
								skip1,
								skip2,
							),
						);
				}
			}
		});
		if (!isEmpty(entryCopy)) {
			same.push(entryCopy);
		}
	});

	return [filteredData.unmatched1, same, different, filteredData.unmatched2];
}

export function checkMatchFieldsInput(data: IDataObject[]) {
	if (data.length === 1 && data[0].field1 === '' && data[0].field2 === '') {
		throw new UserError(
			'You need to define at least one pair of fields in "Fields to Match" to match on',
			{ level: 'warning' },
		);
	}
	for (const [index, pair] of data.entries()) {
		if (pair.field1 === '' || pair.field2 === '') {
			throw new UserError(
				`You need to define both fields in "Fields to Match" for pair ${index + 1},
				 field 1 = '${pair.field1}'
				 field 2 = '${pair.field2}'`,
				{ level: 'warning' },
			);
		}
	}
	return data as PairToMatch[];
}

export function checkInput(input: INodeExecutionData[]) {
	if (!input) return [];
	if (input.some((item) => isEmpty(item.json))) {
		input = input.filter((item) => !isEmpty(item.json));
	}
	return input;
}

export function checkInputAndThrowError(
	input: INodeExecutionData[],
	fields: string[],
	disableDotNotation: boolean,
	inputLabel: string,
) {
	if (input.some((item) => isEmpty(item.json))) {
		input = input.filter((item) => !isEmpty(item.json));
	}
	if (input.length === 0) {
		return input;
	}
	for (const field of fields) {
		const isPresent = (input || []).some((entry) => {
			if (disableDotNotation) {
				return entry.json.hasOwnProperty(field);
			}
			return get(entry.json, field, undefined) !== undefined;
		});
		if (!isPresent) {
			throw new UserError(`Field '${field}' is not present in any of items in '${inputLabel}'`, {
				level: 'warning',
			});
		}
	}
	return input;
}
