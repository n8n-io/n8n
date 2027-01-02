import assign from 'lodash/assign';
import assignWith from 'lodash/assignWith';
import cloneDeep from 'lodash/cloneDeep';
import get from 'lodash/get';
import merge from 'lodash/merge';
import mergeWith from 'lodash/mergeWith';
import type {
	GenericValue,
	IBinaryKeyData,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeParameters,
	IPairedItemData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeHelpers } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { fuzzyCompare, preparePairedItemDataArray } from '@utils/utilities';

import type { ClashResolveOptions, MatchFieldsJoinMode, MatchFieldsOptions } from './interfaces';

type PairToMatch = {
	field1: string;
	field2: string;
};

type EntryMatches = {
	entry: INodeExecutionData;
	matches: INodeExecutionData[];
};

type CompareFunction = <T, U>(a: T, b: U) => boolean;

export function addSuffixToEntriesKeys(data: INodeExecutionData[], suffix: string) {
	return data.map((entry) => {
		const json: IDataObject = {};
		Object.keys(entry.json).forEach((key) => {
			json[`${key}_${suffix}`] = entry.json[key];
		});
		return { ...entry, json };
	});
}

type IndexedEntry = {
	entry: INodeExecutionData;
	index: number;
	values: unknown[];
};

// The token only groups values. Two values that compare as equal must get the
// same token, but one token can hold values that do not compare as equal.
// `isEntriesEqual` makes the final decision for each candidate. The groups
// cover the cross-type cases in `fuzzyCompare`: 1, '1', true and 'true' in any
// case; 0, '0', false and 'false' in any case; and null, undefined and ''.
// A number and the string form of that number also share a token:
// `fuzzyCompare` compares a number with a string by exact `toString()`
// equality, so non-canonical forms such as '1.0', '01' or ' 1 ' never match
// the number 1 and correctly land in different buckets. Objects and
// arrays get no token: an object can compare as equal to its JSON string form,
// so such entries stay in a residual list that each lookup also checks.
function matchValueToken(value: unknown): string | null {
	if (value === undefined || value === null || value === '') return 'empty';
	if (value === true || value === 1) return 'true';
	if (value === false || value === 0) return 'false';
	if (typeof value === 'number') return `value:${value.toString()}`;
	if (typeof value === 'string') {
		const lowerCaseValue = value.toLocaleLowerCase();
		if (lowerCaseValue === 'true' || value === '1') return 'true';
		if (lowerCaseValue === 'false' || value === '0') return 'false';
		return `value:${value}`;
	}
	return null;
}

function buildMatchIndex(
	data: INodeExecutionData[],
	fields: string[],
	disableDotNotation: boolean,
) {
	const buckets = new Map<string, IndexedEntry[]>();
	const residual: IndexedEntry[] = [];
	const all: IndexedEntry[] = [];

	data.forEach((entry, index) => {
		if (entry === undefined) return;

		const values = fields.map((field) =>
			disableDotNotation ? entry.json[field] : get(entry.json, field),
		);
		const indexedEntry: IndexedEntry = { entry, index, values };
		all.push(indexedEntry);

		const tokens = values.map(matchValueToken);
		if (tokens.some((token) => token === null)) {
			residual.push(indexedEntry);
			return;
		}

		const key = JSON.stringify(tokens);
		const bucket = buckets.get(key);
		if (bucket) {
			bucket.push(indexedEntry);
		} else {
			buckets.set(key, [indexedEntry]);
		}
	});

	return { buckets, residual, all };
}

type MatchIndex = ReturnType<typeof buildMatchIndex>;

function findIndexedMatches(
	matchIndex: MatchIndex,
	lookupValues: unknown[],
	multipleMatches: string,
	isEntriesEqual: CompareFunction,
) {
	const tokens = lookupValues.map(matchValueToken);
	let candidates: IndexedEntry[];

	if (tokens.some((token) => token === null)) {
		// An object or array lookup value can match a JSON string, so check all entries.
		candidates = matchIndex.all;
	} else {
		const bucket = matchIndex.buckets.get(JSON.stringify(tokens)) ?? [];
		const { residual } = matchIndex;
		candidates = [];
		let bucketIndex = 0;
		let residualIndex = 0;
		while (bucketIndex < bucket.length || residualIndex < residual.length) {
			if (
				residualIndex >= residual.length ||
				(bucketIndex < bucket.length && bucket[bucketIndex].index < residual[residualIndex].index)
			) {
				candidates.push(bucket[bucketIndex]);
				bucketIndex++;
			} else {
				candidates.push(residual[residualIndex]);
				residualIndex++;
			}
		}
	}

	const matches: IndexedEntry[] = [];
	for (const candidate of candidates) {
		if (lookupValues.every((value, i) => isEntriesEqual(value, candidate.values[i]))) {
			matches.push(candidate);
			if (multipleMatches !== 'all') break;
		}
	}
	return matches;
}

export function findMatches(
	input1: INodeExecutionData[],
	input2: INodeExecutionData[],
	fieldsToMatch: PairToMatch[],
	options: MatchFieldsOptions,
) {
	const data1 = [...input1];
	const data2 = [...input2];

	const isEntriesEqual = fuzzyCompare(options.fuzzyCompare as boolean);
	const disableDotNotation = options.disableDotNotation || false;
	const multipleMatches = (options.multipleMatches as string) || 'all';

	const filteredData = {
		matched: [] as EntryMatches[],
		matched2: [] as INodeExecutionData[],
		unmatched1: [] as INodeExecutionData[],
		unmatched2: [] as INodeExecutionData[],
	};

	const matchedInInput2 = new Set<number>();

	// Index input2 one time. Each lookup then checks only its bucket and the
	// residual entries, not each entry in input2.
	const matchFields = [...new Set(fieldsToMatch.map((matchCase) => matchCase.field2))];
	const matchIndex = buildMatchIndex(data2, matchFields, disableDotNotation);

	matchesLoop: for (const entry1 of data1) {
		const lookup: IDataObject = {};

		fieldsToMatch.forEach((matchCase) => {
			let valueToCompare;
			if (disableDotNotation) {
				valueToCompare = entry1.json[matchCase.field1];
			} else {
				valueToCompare = get(entry1.json, matchCase.field1);
			}
			lookup[matchCase.field2] = valueToCompare;
		});

		for (const fieldValue of Object.values(lookup)) {
			if (fieldValue === undefined) {
				filteredData.unmatched1.push(entry1);
				continue matchesLoop;
			}
		}

		const lookupValues = matchFields.map((field) => lookup[field]);
		const foundedMatches = findIndexedMatches(
			matchIndex,
			lookupValues,
			multipleMatches,
			isEntriesEqual,
		);

		const matches = foundedMatches.map((match) => match.entry);
		foundedMatches.forEach((match) => matchedInInput2.add(match.index));

		if (matches.length) {
			if (
				options.outputDataFrom === 'both' ||
				options.joinMode === 'enrichInput1' ||
				options.joinMode === 'enrichInput2'
			) {
				matches.forEach((match) => {
					filteredData.matched.push({
						entry: entry1,
						matches: [match],
					});
				});
			} else {
				filteredData.matched.push({
					entry: entry1,
					matches,
				});
			}
		} else {
			filteredData.unmatched1.push(entry1);
		}
	}

	data2.forEach((entry, i) => {
		if (matchedInInput2.has(i)) {
			filteredData.matched2.push(entry);
		} else {
			filteredData.unmatched2.push(entry);
		}
	});

	return filteredData;
}

export function selectMergeMethod(clashResolveOptions: ClashResolveOptions) {
	const mergeMode = clashResolveOptions.mergeMode as string;

	if (clashResolveOptions.overrideEmpty) {
		function customizer(targetValue: GenericValue, srcValue: GenericValue) {
			if (srcValue === undefined || srcValue === null || srcValue === '') {
				return targetValue;
			}
		}
		if (mergeMode === 'deepMerge') {
			// Deep-copy first so the merge never writes into the input items. Object.assign keeps
			// the previous top-level copy behaviour, so the output does not change.
			return (target: IDataObject, ...source: IDataObject[]) =>
				mergeWith(Object.assign({}, cloneDeep(target)), ...source, customizer);
		}
		if (mergeMode === 'shallowMerge') {
			return (target: IDataObject, ...source: IDataObject[]) => {
				const targetCopy = Object.assign({}, target);
				return assignWith(targetCopy, ...source, customizer);
			};
		}
	} else {
		if (mergeMode === 'deepMerge') {
			return (target: IDataObject, ...source: IDataObject[]) => merge({}, target, ...source);
		}
		if (mergeMode === 'shallowMerge') {
			return (target: IDataObject, ...source: IDataObject[]) => assign({}, target, ...source);
		}
	}
	return (target: IDataObject, ...source: IDataObject[]) => merge({}, target, ...source);
}

export function mergeMatched(
	matched: EntryMatches[],
	clashResolveOptions: ClashResolveOptions,
	joinMode?: MatchFieldsJoinMode,
) {
	const returnData: INodeExecutionData[] = [];
	let resolveClash = clashResolveOptions.resolveClash as string;

	const mergeIntoSingleObject = selectMergeMethod(clashResolveOptions);

	for (const match of matched) {
		let { entry, matches } = match;

		let json: IDataObject = {};
		let binary: IBinaryKeyData = {};
		let pairedItem: IPairedItemData[] = [];

		if (resolveClash === 'addSuffix') {
			const suffix1 = '1';
			const suffix2 = '2';

			[entry] = addSuffixToEntriesKeys([entry], suffix1);
			matches = addSuffixToEntriesKeys(matches, suffix2);

			json = mergeIntoSingleObject({ ...entry.json }, ...matches.map((item) => item.json));
			binary = mergeIntoSingleObject(
				{ ...entry.binary },
				...matches.map((item) => item.binary as IDataObject),
			);
			pairedItem = [
				...preparePairedItemDataArray(entry.pairedItem),
				...matches.map((item) => preparePairedItemDataArray(item.pairedItem)).flat(),
			];
		} else {
			const preferInput1 = 'preferInput1';
			const preferLast = 'preferLast';

			if (resolveClash === undefined) {
				if (joinMode !== 'enrichInput2') {
					resolveClash = 'preferLast';
				} else {
					resolveClash = 'preferInput1';
				}
			}

			if (resolveClash === preferInput1) {
				const [firstMatch, ...restMatches] = matches;
				json = mergeIntoSingleObject(
					{ ...firstMatch.json },
					...restMatches.map((item) => item.json),
					entry.json,
				);
				binary = mergeIntoSingleObject(
					{ ...firstMatch.binary },
					...restMatches.map((item) => item.binary as IDataObject),
					entry.binary as IDataObject,
				);

				pairedItem = [
					...preparePairedItemDataArray(firstMatch.pairedItem),
					...restMatches.map((item) => preparePairedItemDataArray(item.pairedItem)).flat(),
					...preparePairedItemDataArray(entry.pairedItem),
				];
			}

			if (resolveClash === preferLast) {
				json = mergeIntoSingleObject({ ...entry.json }, ...matches.map((item) => item.json));
				binary = mergeIntoSingleObject(
					{ ...entry.binary },
					...matches.map((item) => item.binary as IDataObject),
				);
				pairedItem = [
					...preparePairedItemDataArray(entry.pairedItem),
					...matches.map((item) => preparePairedItemDataArray(item.pairedItem)).flat(),
				];
			}
		}

		returnData.push({
			json,
			binary,
			pairedItem,
		});
	}

	return returnData;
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

export function checkInput(
	input: INodeExecutionData[],
	fields: string[],
	disableDotNotation: boolean,
	inputLabel: string,
) {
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

export function addSourceField(data: INodeExecutionData[], sourceField: string) {
	return data.map((entry) => {
		const json = {
			...entry.json,
			_source: sourceField,
		};
		return {
			...entry,
			json,
		};
	});
}

export const configuredInputs = (parameters: INodeParameters) => {
	return Array.from({ length: (parameters.numberInputs as number) || 2 }, (_, i) => ({
		type: 'main',
		displayName: `Input ${(i + 1).toString()}`,
	}));
};

export function getNodeInputsData(this: IExecuteFunctions) {
	const returnData: INodeExecutionData[][] = [];

	const inputs = NodeHelpers.getConnectionTypes(this.getNodeInputs()).filter(
		(type) => type === NodeConnectionTypes.Main,
	);

	for (let i = 0; i < inputs.length; i++) {
		try {
			returnData.push(this.getInputData(i) ?? []);
		} catch (error) {
			returnData.push([]);
		}
	}

	return returnData;
}

export const rowToExecutionData = (data: IDataObject): INodeExecutionData => {
	const keys = Object.keys(data);
	const pairedItem: IPairedItemData[] = [];
	const json: IDataObject = {};

	for (const key of keys) {
		if (key.startsWith('pairedItem')) {
			if (data[key] === undefined) continue;
			pairedItem.push(data[key] as IPairedItemData);
		} else {
			json[key] = data[key];
		}
	}

	return { json, pairedItem };
};

export function modifySelectQuery(userQuery: string, inputLength: number): string {
	const selectMatch = userQuery.match(/SELECT\s+(.+?)\s+FROM/i);
	if (!selectMatch) return userQuery;

	let selectedColumns = selectMatch[1].trim();

	if (selectedColumns === '*') {
		return userQuery;
	}

	const pairedItemColumns = [];

	for (let i = 1; i <= inputLength; i++) {
		if (userQuery.includes(`input${i}`)) {
			pairedItemColumns.push(`input${i}.pairedItem AS pairedItem${i}`);
		}
	}

	selectedColumns += pairedItemColumns.length ? ', ' + pairedItemColumns.join(', ') : '';

	return userQuery.replace(selectMatch[0], `SELECT ${selectedColumns} FROM`);
}
