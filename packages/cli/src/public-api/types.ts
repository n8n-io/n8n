import type { Schema } from 'jsonschema';

export type {
	CursorPagination,
	OffsetPagination,
	PaginationCursorDecoded,
	PaginationOffsetDecoded,
} from '@n8n/backend-services';

interface IRequired {
	required?: string[];
}
export interface IDependency {
	if?: { properties: {}; required?: string[] };
	then?: { allOf: IRequired[] };
}

export interface IJsonSchema {
	additionalProperties: false;
	type: 'object';
	properties: { [key: string]: Schema };
	allOf?: IDependency[];
	required: string[];
}

export type PublicApiResult = '2xx' | '4xx' | '5xx';
