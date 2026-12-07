import type { INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { timeToSapDuration } from './TypeConverter';

export type ODataValue = string | number | boolean | null | undefined;

export interface IFormatOptions {
	odataVersion?: 'v2' | 'v4';
	autoDetect?: boolean;
}

function normalizeTypeHint(typeHint: string): string {
	return typeHint.toLowerCase().replace('edm.', '');
}

function detectType(value: ODataValue, options: IFormatOptions = {}): string | undefined {
	const { autoDetect = false } = options;

	if (value === null || value === undefined) return undefined;

	if (typeof value === 'boolean') return 'boolean';
	if (typeof value === 'number') return 'number';

	if (typeof value === 'string' && autoDetect) {
		if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
			return 'guid';
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}/.test(value)) return 'datetimeoffset';
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?$/.test(value)) return 'datetime';
		if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'date';
		if (/^\d{2}:\d{2}:\d{2}(\.\d{3})?$/.test(value)) return 'timeofday';
		return 'string';
	}

	return autoDetect ? 'string' : undefined;
}

function formatString(value: ODataValue): string {
	return `'${String(value).replace(/'/g, "''")}'`;
}

function formatNumber(value: ODataValue): string {
	return String(value);
}

function formatBoolean(value: ODataValue): string {
	return String(value).toLowerCase();
}

function formatGuid(value: ODataValue, options: IFormatOptions = {}): string {
	const guid = String(value).toLowerCase();
	return options.odataVersion === 'v4' ? guid : `guid'${guid}'`;
}

function formatDate(value: ODataValue): string {
	return String(value);
}

function formatDateTime(value: ODataValue): string {
	let text = String(value);
	// A timezone offset converts to UTC, as isoToSapDate does for a request
	// body; cutting it off would shift the time by the offset
	if (/[+-]\d{2}:\d{2}$/.test(text)) {
		const ts = Date.parse(text);
		if (!isNaN(ts)) text = new Date(ts).toISOString();
	}
	const cleanDate = text
		.replace(/\.\d{3}Z$/, '')
		.replace(/Z$/, '')
		.replace(/[+-]\d{2}:\d{2}$/, '');
	return `datetime'${cleanDate}'`;
}

function formatDateTimeOffset(value: ODataValue): string {
	return `datetimeoffset'${String(value)}'`;
}

/** HH:MM:SS of a time or of the time part of an ISO timestamp */
function clockTime(value: ODataValue): string {
	const text = String(value);
	if (!text.includes('T')) return text;
	return text
		.split('T')[1]
		.replace(/\.\d+/, '')
		.replace(/Z$/, '')
		.replace(/[+-]\d{2}:\d{2}$/, '');
}

function formatTime(value: ODataValue): string {
	return `time'${clockTime(value)}'`;
}

/**
 * V2 Edm.Time is a duration: time'PT09H15M00S'. A value in that form passes
 * through; a time of day converts as in a request body. A value that is no
 * time of day stays as given, and the service answers with its error.
 */
function formatDuration(value: ODataValue): string {
	if (typeof value === 'string' && value.startsWith('PT')) return `time'${value}'`;
	const clock = clockTime(value);
	return `time'${timeToSapDuration(clock) ?? clock}'`;
}

function formatDecimal(value: ODataValue): string {
	return `${String(value)}M`;
}

const FORMAT_MAP: Record<string, (value: ODataValue, options?: IFormatOptions) => string> = {
	boolean: formatBoolean,
	datetime: formatDateTime,
	datetimeoffset: formatDateTimeOffset,
	date: formatDate,
	time: formatDuration,
	timeofday: formatTime,
	guid: formatGuid,
	decimal: formatDecimal,
	number: formatNumber,
	int16: formatNumber,
	int32: formatNumber,
	int64: formatNumber,
	single: formatNumber,
	double: formatNumber,
	byte: formatNumber,
	string: formatString,
};

/** Whether a declared Edm type has a literal form here */
export function hasFormatter(typeHint: string): boolean {
	return Object.hasOwn(FORMAT_MAP, normalizeTypeHint(typeHint));
}

export function formatODataValue(
	value: ODataValue,
	typeHint: string | undefined,
	options: IFormatOptions,
	node: INode,
): string {
	if (value === null || value === undefined) return 'null';

	const type = typeHint ? normalizeTypeHint(typeHint) : (detectType(value, options) ?? 'string');

	const formatter = FORMAT_MAP[type];
	if (!formatter) {
		throw new NodeOperationError(node, `No formatter available for type: ${type}`);
	}

	return formatter(value, options);
}
