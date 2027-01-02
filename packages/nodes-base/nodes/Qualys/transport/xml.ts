import { isRecord } from '@n8n/utils/is-record';
import type { IDataObject } from 'n8n-workflow';
import { parseStringPromise } from 'xml2js';

/** Elements that repeat, so they stay arrays when a response has only one. */
const ALWAYS_ARRAY = new Set([
	'HOST',
	'DETECTION',
	'SCAN',
	'TAG',
	'ASSET_GROUP',
	'USER',
	'ID_RANGE',
	'PARAM',
	'WARNING',
]);

/**
 * Lists keyed by an attribute, which become one object.
 *   <QDS_FACTOR name="CVSS">4.7</QDS_FACTOR>     -> { CVSS: '4.7' }
 *   <VULN_COUNT qds_severity="2">50</VULN_COUNT> -> { '2': 50 }
 */
const ATTRIBUTE_KEYED: Record<string, string> = {
	QDS_FACTOR: 'name',
	VULN_COUNT: 'qds_severity',
};

/** Names stay strings, also when they have only digits. */
const NAME_ELEMENTS = new Set([
	'DNS',
	'HOSTNAME',
	'DOMAIN',
	'FQDN',
	'NETBIOS',
	'NAME',
	'TITLE',
	'USER_LOGIN',
]);

function coerce(name: string, value: string): string | number | null {
	const trimmed = value.trim();

	// Qualys sends the text "null" for an absent value.
	if (trimmed === '' || trimmed === 'null') {
		return null;
	}

	// Leading zeros are significant in identifiers, and longer integers lose precision.
	if (!NAME_ELEMENTS.has(name) && /^(0|-?[1-9]\d{0,14})$/.test(trimmed)) {
		return Number(trimmed);
	}

	return trimmed;
}

function keyByAttribute(name: string, attribute: string, items: unknown[]): IDataObject {
	const out: IDataObject = {};

	for (const item of items) {
		if (isRecord(item) && isRecord(item.$) && item.$[attribute] !== undefined) {
			out[String(item.$[attribute])] = coerce(name, String(item._ ?? ''));
		}
	}

	return out;
}

/** Convert an xml2js node: attributes are under `$`, text under `_`, children are arrays. */
function toValue(name: string, node: unknown): IDataObject[string] {
	if (!isRecord(node)) {
		return coerce(name, String(node ?? ''));
	}

	const { $: attributes, _: text, ...children } = node;
	const out: IDataObject = {};

	for (const [key, value] of Object.entries(isRecord(attributes) ? attributes : {})) {
		out[key] = coerce(key, String(value));
	}

	if (text !== undefined) {
		out.value = coerce(name, String(text));
	}

	for (const [key, child] of Object.entries(children)) {
		const items: unknown[] = Array.isArray(child) ? child : [child];
		if (ATTRIBUTE_KEYED[key]) {
			out[key] = keyByAttribute(key, ATTRIBUTE_KEYED[key], items);
			continue;
		}

		const values = items.map((item) => toValue(key, item));
		out[key] = (
			values.length === 1 && !ALWAYS_ARRAY.has(key) ? values[0] : values
		) as IDataObject[string];
	}

	// QDS_FACTORS holds only QDS_FACTOR elements, so give their object directly.
	return name === 'QDS_FACTORS' && out.QDS_FACTOR ? out.QDS_FACTOR : out;
}

/** Parse a Qualys XML response into plain objects. Malformed XML throws. */
export async function parseQualysXml(xml: string): Promise<IDataObject> {
	const parsed: unknown = await parseStringPromise(xml, { trim: true });
	const out: IDataObject = {};

	for (const [root, node] of Object.entries(isRecord(parsed) ? parsed : {})) {
		out[root] = toValue(root, node);
	}

	return out;
}

/** Walk a dotted path. A missing link gives undefined. */
export function pluck(source: unknown, path: string): unknown {
	return path
		.split('.')
		.reduce((current, key) => (isRecord(current) ? current[key] : undefined), source);
}

/** Qualys gives the URL of the next batch in `RESPONSE.WARNING`. No URL means no more records. */
export function findNextBatchUrl(body: IDataObject): string | undefined {
	for (const root of Object.values(body)) {
		const warnings = pluck(root, 'RESPONSE.WARNING');
		for (const warning of Array.isArray(warnings) ? warnings : []) {
			const url = pluck(warning, 'URL');
			if (typeof url === 'string') {
				return url;
			}
		}
	}

	return undefined;
}

/** The message in a Qualys `SIMPLE_RETURN` error response. */
export function extractXmlErrorMessage(body: string): string | undefined {
	const text = /<TEXT>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/TEXT>/i.exec(body);
	return text?.[1]?.trim() || undefined;
}
