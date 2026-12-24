import type { TestWorldValue } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import type { INode, INodePropertyOptions } from 'n8n-workflow';
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import type { AgentJsonToolRef } from '../types';
import {
	collectParameterValues,
	listItemLabel,
	normalizeParameterPath,
	parameterValueKey,
	testWorldValuesInUse,
	testWorldValuesMessage,
} from '../utils/testWorldValues';

/**
 * Knows which values of a node tool the user picked from the test world. A value counts from the
 * moment that the user picks it from a list of a test chat, until the parameter gets another value
 * or a list of the real service has the value too. So it never guesses by the format of an ID.
 */
export function useTestWorldValues(
	savedTool: Readonly<Ref<AgentJsonToolRef | undefined>>,
	node: Readonly<Ref<INode | null>>,
) {
	const nodeTypesStore = useNodeTypesStore();
	const i18n = useI18n();
	const testWorldValues = ref<TestWorldValue[]>([]);
	/** The labels of the values in the lists of the test world. */
	const listed = new Map<string, string>();
	/** Values that did not come from the test world: saved, typed or in a list of the real service. */
	const trusted = new Set<string>();

	const listKey = (path: string, { value }: INodePropertyOptions) =>
		parameterValueKey({ path: normalizeParameterPath(path), value });

	function onTestWorldList(path: string, items: INodePropertyOptions[]) {
		for (const item of items) listed.set(listKey(path, item), listItemLabel(item));
	}

	function onRealList(path: string, items: INodePropertyOptions[]) {
		for (const item of items) trusted.add(listKey(path, item));
		testWorldValues.value = testWorldValues.value.filter(
			(value) => !trusted.has(parameterValueKey(value)),
		);
	}

	const stopListening = nodeTypesStore.$onAction(({ name, args, after }) => {
		if (name !== 'getNodeParameterOptions' && name !== 'getResourceLocatorResults') return;
		const [{ path, nodeTypeAndVersion }] = args;
		if (nodeTypeAndVersion.name !== node.value?.type) return;
		if (nodeTypesStore.isParameterListSourceActive) return;
		after((list) => onRealList(path, Array.isArray(list) ? list : (list?.results ?? [])));
	});
	onScopeDispose(stopListening);

	function onParameters(parameters: INode['parameters'] | undefined) {
		const marked = new Map(
			testWorldValues.value.map((value) => [parameterValueKey(value), value] as const),
		);
		const inUse = new Map<string, TestWorldValue>();
		for (const { path, value, fromList } of collectParameterValues(parameters)) {
			const key = parameterValueKey({ path, value });
			if (trusted.has(key)) continue;
			const name = fromList ? listed.get(key) : undefined;
			const mark = marked.get(key) ?? (name === undefined ? undefined : { path, value, name });
			if (mark) inUse.set(key, mark);
			else trusted.add(key);
		}
		testWorldValues.value = [...inUse.values()];
	}

	watch(
		savedTool,
		(tool) => {
			trusted.clear();
			testWorldValues.value = testWorldValuesInUse(tool);
			if (tool?.type === 'node') onParameters(tool.node.nodeParameters as INode['parameters']);
		},
		{ immediate: true, flush: 'sync' },
	);
	watch(() => node.value?.parameters, onParameters, { flush: 'sync' });

	const message = computed(() => testWorldValuesMessage(i18n, testWorldValues.value));

	return { testWorldValues, message, onTestWorldList };
}
