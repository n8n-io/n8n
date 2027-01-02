import get from 'lodash/get';
import set from 'lodash/set';
import toPath from 'lodash/toPath';
import unset from 'lodash/unset';
import {
	NodeOperationError,
	deepCopy,
	isSafeObjectProperty,
	NodeConnectionTypes,
	READ_ONLY_ANNOTATIONS,
	setSafeObjectProperty,
} from 'n8n-workflow';
import type {
	IBinaryData,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { prepareFieldsArray } from '../utils/utils';
import { FieldsTracker } from './utils';

export class SplitOut implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Split Out',
		name: 'splitOut',
		icon: 'node:split-out',
		iconColor: 'violet',
		group: ['transform'],
		subtitle: '',
		version: [1, 1.1],
		description: 'Turn a list inside item(s) into separate items',
		annotations: READ_ONLY_ANNOTATIONS,
		defaults: {
			name: 'Split Out',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		builderHint: {
			relatedNodes: [
				{
					nodeType: 'n8n-nodes-base.aggregate',
					relationHint: 'Reverse operation - combine items back',
				},
			],
		},
		properties: [
			{
				displayName: 'Fields To Split Out',
				name: 'fieldToSplitOut',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'Drag fields from the left or type their names',
				description:
					'The name of the input fields to break out into separate items. Separate multiple field names by commas. For binary data, use $binary.',
				requiresDataPath: 'multiple',
				hint: 'Use $binary to split out the input item by binary data',
				builderHint: {
					propertyHint:
						'Must be a field name (or comma-separated list of field names) as it appears inside $json. Examples: "issues" when $json is { issues: [...] }; "user.addresses" for nested arrays (dot notation supported — disable via Options > Disable Dot Notation if keys contain literal dots); "fieldA,fieldB" to split multiple arrays. Write the key/path directly — do NOT prefix with "$json." or pass "$json" (that is the whole item, not a field name). Use "$binary" only when splitting binary data. If the upstream item is an array at $json root (no wrapping key), restructure it first (Set/Code) so the array lives under a named key.',
				},
			},
			{
				displayName: 'Include',
				name: 'include',
				type: 'options',
				options: [
					{
						name: 'No Other Fields',
						value: 'noOtherFields',
					},
					{
						name: 'All Other Fields',
						value: 'allOtherFields',
					},
					{
						name: 'Selected Other Fields',
						value: 'selectedOtherFields',
					},
				],
				default: 'noOtherFields',
				description: 'Whether to copy any other fields into the new items',
			},
			{
				displayName: 'Fields To Include',
				name: 'fieldsToInclude',
				type: 'string',
				placeholder: 'e.g. email, name',
				requiresDataPath: 'multiple',
				description: 'Fields in the input items to aggregate together',
				default: '',
				displayOptions: {
					show: {
						include: ['selectedOtherFields'],
					},
				},
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				options: [
					{
						displayName: 'Disable Dot Notation',
						name: 'disableDotNotation',
						type: 'boolean',
						default: false,
						description:
							'Whether to disallow referencing child fields using `parent.child` in the field name',
					},
					{
						displayName: 'Destination Field Name',
						name: 'destinationFieldName',
						type: 'string',
						requiresDataPath: 'multiple',
						default: '',
						description: 'The field in the output under which to put the split field contents',
					},
					{
						displayName: 'Include Binary',
						name: 'includeBinary',
						type: 'boolean',
						default: false,
						description: 'Whether to include the binary data in the new items',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const returnData: INodeExecutionData[] = [];
		const items = this.getInputData();
		const fieldsTracker = new FieldsTracker();
		const nodeVersion = this.getNode().typeVersion;

		for (let i = 0; i < items.length; i++) {
			const fieldsToSplitOut = prepareFieldsArray(
				this.getNodeParameter('fieldToSplitOut', i) as string | string[],
				'Fields To Split Out',
			).map((field) => String(field).replace(/^\$json\./, ''));

			const options = this.getNodeParameter('options', i, {});

			const disableDotNotation = options.disableDotNotation as boolean;

			const destinationFields = ((options.destinationFieldName as string) || '')
				.split(',')
				.filter((field) => field.trim() !== '')
				.map((field) => field.trim());
			const supportsDestinationPaths =
				nodeVersion >= 1.1 && !disableDotNotation && destinationFields.length > 0;

			if (destinationFields.length && destinationFields.length !== fieldsToSplitOut.length) {
				throw new NodeOperationError(
					this.getNode(),
					'If multiple fields to split out are given, the same number of destination fields must be given',
				);
			}

			const include = this.getNodeParameter('include', i) as
				| 'selectedOtherFields'
				| 'allOtherFields'
				| 'noOtherFields';

			const multiSplit = fieldsToSplitOut.length > 1;

			const item = { ...items[i].json };
			const splited: INodeExecutionData[] = [];
			const pendingDestinationWrites: Array<Array<[field: string, value: IDataObject[string]]>> =
				[];
			const setOutputField = (
				target: IDataObject,
				elementIndex: number,
				field: string,
				value: IDataObject[string],
			) => {
				if (supportsDestinationPaths) {
					pendingDestinationWrites[elementIndex] ??= [];
					pendingDestinationWrites[elementIndex].push([field, deepCopy(value)]);
				} else {
					setSafeObjectProperty(target, field, value);
				}
			};
			const assertSafeOutputField = (field: string) => {
				const path = supportsDestinationPaths ? toPath(field) : [field];
				const reservedProperty = path.find((segment) => !isSafeObjectProperty(segment));
				if (reservedProperty !== undefined) {
					throw new NodeOperationError(
						this.getNode(),
						`The output field "${field}" contains the reserved property "${reservedProperty}"`,
						{ description: 'Change the field name and try again.' },
					);
				}
			};

			for (const [entryIndex, fieldToSplitOut] of fieldsToSplitOut.entries()) {
				const destinationFieldName = destinationFields[entryIndex] || '';
				const fieldName = destinationFieldName || fieldToSplitOut;
				if (fieldToSplitOut !== '$binary') assertSafeOutputField(fieldName);

				let entityToSplit: IDataObject[] = [];

				if (fieldToSplitOut === '$binary') {
					entityToSplit = Object.entries(items[i].binary || {}).map(([key, value]) => ({
						[key]: value,
					}));
				} else {
					if (!disableDotNotation) {
						entityToSplit = get(item, fieldToSplitOut) as IDataObject[];
					} else {
						entityToSplit = item[fieldToSplitOut] as IDataObject[];
					}

					fieldsTracker.add(fieldToSplitOut);

					const entryExists = entityToSplit !== undefined;

					if (!entryExists) {
						entityToSplit = [];
					}

					fieldsTracker.update(fieldToSplitOut, entryExists);

					if (typeof entityToSplit !== 'object' || entityToSplit === null) {
						entityToSplit = [entityToSplit] as unknown as IDataObject[];
					}

					if (!Array.isArray(entityToSplit)) {
						entityToSplit = Object.values(entityToSplit);
					}
				}

				for (const [elementIndex, element] of entityToSplit.entries()) {
					if (splited[elementIndex] === undefined) {
						splited[elementIndex] = { json: {}, pairedItem: { item: i } };
					}

					if (fieldToSplitOut === '$binary') {
						if (splited[elementIndex].binary === undefined) {
							splited[elementIndex].binary = {};
						}
						splited[elementIndex].binary[Object.keys(element)[0]] = Object.values(
							element,
						)[0] as IBinaryData;

						continue;
					}

					if (typeof element === 'object' && element !== null && include === 'noOtherFields') {
						if (destinationFieldName === '' && !multiSplit) {
							splited[elementIndex] = {
								json: { ...splited[elementIndex].json, ...element },
								pairedItem: { item: i },
							};
						} else {
							setOutputField(splited[elementIndex].json, elementIndex, fieldName, element);
						}
					} else {
						setOutputField(splited[elementIndex].json, elementIndex, fieldName, element);
					}
				}
			}

			// Copy the item once and remove the split fields before the loop.
			// Copying the full item per output item also copies the split
			// array each time, which makes large arrays quadratic.
			let otherFields: IDataObject | undefined;
			if (include === 'allOtherFields' && splited.length > 0) {
				otherFields = deepCopy(item);
				for (const fieldToSplitOut of fieldsToSplitOut) {
					if (!disableDotNotation) {
						unset(otherFields, fieldToSplitOut);
					} else {
						delete otherFields[fieldToSplitOut];
					}
				}
			}

			for (const [elementIndex, splitEntry] of splited.entries()) {
				let newItem: INodeExecutionData = splitEntry;

				if (otherFields !== undefined) {
					// Copy per output item so nested fields stay isolated
					// between output items and from the input item.
					newItem.json = { ...deepCopy(otherFields), ...splitEntry.json };
				}

				if (include === 'selectedOtherFields') {
					const fieldsToInclude = prepareFieldsArray(
						this.getNodeParameter('fieldsToInclude', i, '') as string,
						'Fields To Include',
					);

					if (!fieldsToInclude.length) {
						throw new NodeOperationError(this.getNode(), 'No fields specified', {
							description: 'Please add a field to include',
						});
					}

					for (const field of fieldsToInclude) {
						if (!disableDotNotation) {
							splitEntry.json[field] = get(item, field);
						} else {
							splitEntry.json[field] = item[field];
						}
					}

					newItem = splitEntry;
				}

				const destinationWrites = pendingDestinationWrites[elementIndex] ?? [];
				if (destinationWrites.length > 0) {
					newItem.json = deepCopy(newItem.json);
				}
				for (const [field, value] of destinationWrites) {
					set(newItem.json, field, value);
				}

				const includeBinary = options.includeBinary as boolean;

				if (includeBinary) {
					if (items[i].binary && !newItem.binary) {
						newItem.binary = items[i].binary;
					}
				}

				returnData.push(newItem);
			}
		}

		const hints = fieldsTracker.getHints();

		if (hints.length) {
			this.addExecutionHints(...hints);
		}

		return [returnData];
	}
}
