import { formatPemBlock } from '@n8n/utils/format-pem-block';
import get from 'lodash/get';
import set from 'lodash/set';
import { Binary, MongoClient, ObjectId } from 'mongodb';
import { NodeOperationError } from 'n8n-workflow';
import type {
	ICredentialDataDecryptedObject,
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
} from 'n8n-workflow';
import { createSecureContext } from 'tls';

import { routeBinaryProperties } from '@utils/binary';
import { isScalarMatchValue } from '@utils/query-parameters';

import type {
	IMongoCredentials,
	IMongoCredentialsType,
	IMongoParametricCredentials,
} from './mongoDb.types';

export function sanitizeMongoUriInMessage(error: unknown, connectionString: string): string {
	const message = error instanceof Error ? error.message : String(error);

	if (connectionString) {
		const scheme = /^mongodb(?:\+srv)?:\/\//i.exec(connectionString)?.[0] ?? '';
		const sanitizedMessage = message.replaceAll(connectionString, `${scheme}[REDACTED]`);
		if (sanitizedMessage !== message) return sanitizedMessage;
	}

	return message.replace(/mongodb(\+srv)?:\/\/(?=[^\s]*@)[^\s]+/gi, 'mongodb$1://[REDACTED]');
}

/**
 * Standard way of building the MongoDB connection string, unless overridden with a provided string
 *
 * @param {ICredentialDataDecryptedObject} credentials MongoDB credentials to use, unless conn string is overridden
 */
export function buildParameterizedConnString(credentials: IMongoParametricCredentials): string {
	const user = (credentials.user ?? '').trim();
	const host = (credentials.host ?? '').trim();

	if (credentials.port) {
		return `mongodb://${user}:${credentials.password}@${host}:${credentials.port}`;
	} else {
		return `mongodb+srv://${user}:${credentials.password}@${host}`;
	}
}

// Driver 7 rejects these options. Drivers 4 to 6 ignored them, so removing them keeps old connection strings working.
const OBSOLETE_URI_OPTIONS = ['usenewurlparser', 'useunifiedtopology'];

export function removeObsoleteUriOptions(connectionString: string): string {
	const queryStart = connectionString.indexOf('?');
	if (queryStart === -1) return connectionString;

	const base = connectionString.slice(0, queryStart);
	const options = connectionString
		.slice(queryStart + 1)
		.split('&')
		.filter((option) => {
			// Decode the name like the driver does, so percent-encoded names also match.
			const [name = ''] = new URLSearchParams(option).keys();
			return !OBSOLETE_URI_OPTIONS.includes(name.toLowerCase());
		});

	return options.length ? `${base}?${options.join('&')}` : base;
}

/**
 * Build mongoDb connection string and resolve database name.
 * If a connection string override value is provided, that will be used in place of individual args
 *
 * @param {ICredentialDataDecryptedObject} credentials raw/input MongoDB credentials to use
 */
export function buildMongoConnectionParams(
	node: INode,
	credentials: IMongoCredentialsType,
): IMongoCredentials {
	const sanitizedDbName =
		credentials.database && credentials.database.trim().length > 0
			? credentials.database.trim()
			: '';
	if (credentials.configurationType === 'connectionString') {
		if (credentials.connectionString && credentials.connectionString.trim().length > 0) {
			return {
				connectionString: removeObsoleteUriOptions(credentials.connectionString.trim()),
				database: sanitizedDbName,
			};
		} else {
			throw new NodeOperationError(
				node,
				'Cannot override credentials: valid MongoDB connection string not provided ',
			);
		}
	} else {
		return {
			connectionString: buildParameterizedConnString(credentials),
			database: sanitizedDbName,
		};
	}
}

/**
 * Verify credentials. If ok, build mongoDb connection string and resolve database name.
 *
 * @param {ICredentialDataDecryptedObject} credentials raw/input MongoDB credentials to use
 */
export function validateAndResolveMongoCredentials(
	node: INode,
	credentials?: ICredentialDataDecryptedObject,
): IMongoCredentials {
	if (credentials === undefined) {
		throw new NodeOperationError(node, 'No credentials got returned!');
	} else {
		return buildMongoConnectionParams(node, credentials as unknown as IMongoCredentialsType);
	}
}

function describeUpdateKeyValueType(value: unknown): string {
	if (value === null) return 'null';
	if (Array.isArray(value)) return 'array';
	if (value instanceof Date) return 'date';
	return typeof value;
}

function invalidUpdateKeyValueError(
	node: INode,
	updateKey: string,
	value: unknown,
	itemIndex?: number,
) {
	return new NodeOperationError(
		node,
		`The value of "${updateKey}" must be a string, number, boolean, or date`,
		{
			itemIndex,
			description: `Got ${describeUpdateKeyValueType(value)} instead. Objects, arrays, and null are not allowed as the match value.`,
		},
	);
}

export function buildUpdateFilter(
	node: INode,
	item: IDataObject,
	updateKey: string,
	itemIndex?: number,
): IDataObject {
	if (!updateKey) {
		throw new NodeOperationError(node, 'The Update Key must not be empty', {
			itemIndex,
			description:
				'Enter the name of the field that identifies the document. If you use an expression, check that it returns a value',
		});
	}

	// A leading `$` makes the key a query operator (`$expr`, `$where`), not a field name
	if (updateKey.startsWith('$')) {
		throw new NodeOperationError(node, 'The Update Key must not start with "$"', {
			itemIndex,
			description: 'Enter the name of a document field, not a query operator',
		});
	}

	const value = get(item, updateKey);

	if (!isScalarMatchValue(value)) {
		throw invalidUpdateKeyValueError(node, updateKey, value, itemIndex);
	}

	if (updateKey === '_id') {
		if (typeof value !== 'string' || !ObjectId.isValid(value)) {
			throw new NodeOperationError(node, 'The value of "_id" must be a valid ObjectId string', {
				itemIndex,
			});
		}
		return { _id: new ObjectId(value) };
	}

	return { [updateKey]: value };
}

export function prepareItems({
	items,
	fields,
	updateKey = '',
	useDotNotation = false,
	dateFields = [],
	isUpdate = false,
	node,
}: {
	items: INodeExecutionData[];
	fields: string[];
	updateKey?: string;
	useDotNotation?: boolean;
	dateFields?: string[];
	isUpdate?: boolean;
	node: INode;
}) {
	let data = items;

	if (updateKey) {
		if (!fields.includes(updateKey)) {
			fields.push(updateKey);
		}
		data = items.filter((item) => item.json[updateKey] !== undefined);
	}

	const preparedItems = data.map(({ json }, itemIndex) => {
		const updateItem: IDataObject = {};

		for (const field of fields) {
			let fieldData;

			if (useDotNotation) {
				fieldData = get(json, field, null);
			} else {
				fieldData = json[field] !== undefined ? json[field] : null;
			}

			if (fieldData && dateFields.includes(field)) {
				fieldData = new Date(fieldData as string);
			}

			if (field === updateKey && !isScalarMatchValue(fieldData)) {
				throw invalidUpdateKeyValueError(node, updateKey, fieldData, itemIndex);
			}

			if (useDotNotation && !isUpdate) {
				set(updateItem, field, fieldData);
			} else {
				updateItem[field] = fieldData;
			}
		}

		return updateItem;
	});

	return preparedItems;
}

export function prepareFields(fields: string) {
	return fields
		.split(',')
		.map((field) => field.trim())
		.filter((field) => !!field);
}

export function stringifyObjectIDs(items: INodeExecutionData[]) {
	items.forEach((item) => {
		if (item._id instanceof ObjectId) {
			item.json._id = item._id.toString();
		}
		if (item.id instanceof ObjectId) {
			item.json.id = item.id.toString();
		}
	});

	return items;
}

const mongoValueToBuffer = (value: unknown): Buffer | undefined => {
	if (value instanceof Binary) return Buffer.from(value.buffer);
	if (Buffer.isBuffer(value)) return value;
	return undefined;
};

// v1.4+: move top-level binary fields to the item's binary output, and deep-serialize
// the remaining document so nested ObjectIds/Dates become JSON-safe (hex/ISO) strings.
// (Deeply-nested binary values still serialize to base64 within json.)
export async function serializeMongoItems(
	this: IExecuteFunctions,
	items: INodeExecutionData[],
): Promise<INodeExecutionData[]> {
	return await Promise.all(
		items.map(async (item) => {
			const { json, binary: routed } = await routeBinaryProperties.call(
				this,
				item.json,
				mongoValueToBuffer,
			);

			const result: INodeExecutionData = { ...item, json };
			if (item.binary !== undefined || Object.keys(routed).length) {
				result.binary = { ...(item.binary ?? {}), ...routed };
			}
			return result;
		}),
	);
}

export async function connectMongoClient(
	connectionString: string,
	nodeVersion: number,
	credentials: IDataObject = {},
) {
	let client: MongoClient;
	const driverInfo = {
		name: 'n8n_crud',
		version: nodeVersion > 0 ? nodeVersion.toString() : 'unknown',
	};

	if (credentials.tls) {
		const ca = credentials.ca ? formatPemBlock(credentials.ca as string) : undefined;
		const cert = credentials.cert ? formatPemBlock(credentials.cert as string) : undefined;
		const key = credentials.key ? formatPemBlock(credentials.key as string) : undefined;
		const passphrase = (credentials.passphrase as string) || undefined;

		const secureContext = createSecureContext({
			ca,
			cert,
			key,
			passphrase,
		});

		client = await MongoClient.connect(connectionString, {
			tls: true,
			secureContext,
			driverInfo,
		});
	} else {
		client = await MongoClient.connect(connectionString, { driverInfo });
	}
	return client;
}
