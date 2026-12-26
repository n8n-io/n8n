import type { TestWorldValue } from '@n8n/api-types';
import type { useI18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';
import { isResourceLocatorValue } from 'n8n-workflow';

import type { AgentJsonToolRef } from '@/features/agents/types';

export interface ParameterValue {
	path: string;
	value: TestWorldValue['value'];
	/** False for a value that the user typed, for example the ID in a resource locator. */
	fromList: boolean;
	/** The link of the picked item. The value becomes this link when the user switches to "By URL". */
	url?: string;
}

/** An index changes when the user removes a row of a repeated group, so a path has none. */
export function normalizeParameterPath(path: string): string {
	return path.replace(/^parameters\./, '').replace(/\[\d+\]/g, '');
}

export function parameterValueKey({ path, value }: Pick<ParameterValue, 'path' | 'value'>): string {
	return JSON.stringify([path, value]);
}

const MAX_LABEL_LENGTH = 100;

/** The label of a list item. A node can return an item without one, or with one that is no text. */
export function listItemLabel({ name, value }: { name: unknown; value: unknown }): string {
	const label = typeof name === 'string' || typeof name === 'number' ? String(name).trim() : '';
	// Counts characters and not UTF-16 units, so the cut never splits an emoji.
	return [...(label || String(value))].slice(0, MAX_LABEL_LENGTH).join('');
}

/** The values of the parameters that a list can hold. Empty values are left out. */
export function collectParameterValues(
	parameter: unknown,
	path = '',
	fromList = true,
): ParameterValue[] {
	if (Array.isArray(parameter)) {
		return parameter.flatMap((item) => collectParameterValues(item, path, fromList));
	}
	if (isResourceLocatorValue(parameter)) {
		const { value, mode, cachedResultUrl: url } = parameter;
		return collectParameterValues(value, path, mode === 'list').map((item) =>
			url ? { ...item, url } : item,
		);
	}
	if (isRecord(parameter)) {
		return Object.entries(parameter).flatMap(([key, item]) =>
			collectParameterValues(item, path ? `${path}.${key}` : key),
		);
	}
	// A switch to an expression puts `=` before the value, which is then still the same value.
	if (typeof parameter === 'string' && parameter.startsWith('=') && !parameter.includes('{{')) {
		return collectParameterValues(parameter.slice(1), path, false);
	}
	return (typeof parameter === 'string' && parameter !== '') ||
		(typeof parameter === 'number' && Number.isFinite(parameter)) ||
		typeof parameter === 'boolean'
		? [{ path, value: parameter, fromList }]
		: [];
}

/** The saved test world values that the parameters of the tool still have. */
export function testWorldValuesInUse(tool: AgentJsonToolRef | undefined): TestWorldValue[] {
	if (tool?.type !== 'node' || !tool.node.testWorldValues?.length) return [];
	const current = new Set(
		collectParameterValues(tool.node.nodeParameters).map((value) => parameterValueKey(value)),
	);
	return tool.node.testWorldValues.filter((value) => current.has(parameterValueKey(value)));
}

export function withTestWorldValues(
	tool: AgentJsonToolRef,
	testWorldValues: TestWorldValue[],
): AgentJsonToolRef {
	if (tool.type !== 'node') return tool;
	const { testWorldValues: _replaced, ...node } = tool.node;
	return { ...tool, node: testWorldValues.length > 0 ? { ...node, testWorldValues } : node };
}

export function testWorldValuesMessage(
	i18n: Pick<ReturnType<typeof useI18n>, 'baseText'>,
	values: TestWorldValue[],
): string | undefined {
	if (values.length === 0) return undefined;
	const names = [...new Set(values.map(({ name }) => name))];
	return i18n.baseText('agents.toolConfig.testWorldValues', {
		adjustToNumber: names.length,
		interpolate: { names: names.join(', ') },
	});
}
