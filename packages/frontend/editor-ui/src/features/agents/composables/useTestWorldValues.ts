import type { TestWorldValue } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import type { INode, INodeListSearchItems, INodePropertyOptions } from 'n8n-workflow';
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import type { AgentJsonToolRef } from '@/features/agents/types';
import {
	collectParameterValues,
	listItemLabel,
	normalizeParameterPath,
	parameterValueKey,
	testWorldValuesInUse,
	testWorldValuesMessage,
} from '@/features/agents/utils/testWorldValues';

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
	/** The marks of this form, also of values that the user replaced. They return with the value. */
	const marks = new Map<string, TestWorldValue>();
	/** Real values: saved without a mark, set by the node or in a list of the real service. */
	const trusted = new Set<string>();
	/** Values that the user typed. They can still be picked from the test world later. */
	const typed = new Set<string>();

	const listKey = (path: string, value: TestWorldValue['value']) =>
		parameterValueKey({ path: normalizeParameterPath(path), value });

	function onTestWorldList(path: string, items: INodePropertyOptions[]) {
		for (const item of items) listed.set(listKey(path, item.value), listItemLabel(item));
	}

	function onRealList(path: string, items: INodeListSearchItems[]) {
		for (const { value, url } of items) {
			trusted.add(listKey(path, value));
			if (url) trusted.add(listKey(path, url));
		}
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
		const inUse = new Map<string, TestWorldValue>();
		for (const { path, value, fromList, url } of collectParameterValues(parameters)) {
			const key = parameterValueKey({ path, value });
			if (trusted.has(key)) continue;
			const name = marks.get(key)?.name ?? (fromList ? listed.get(key) : undefined);
			if (name !== undefined) {
				const mark = { path, value, name };
				marks.set(key, mark);
				if (url) marks.set(parameterValueKey({ path, value: url }), { path, value: url, name });
				inUse.set(key, mark);
			} else if (!fromList) typed.add(key);
			else if (!typed.has(key)) trusted.add(key);
		}
		testWorldValues.value = [...inUse.values()];
	}

	watch(
		savedTool,
		(tool) => {
			marks.clear();
			trusted.clear();
			typed.clear();
			const saved = testWorldValuesInUse(tool);
			for (const mark of saved) marks.set(parameterValueKey(mark), mark);
			const parameters = tool?.type === 'node' ? tool.node.nodeParameters : undefined;
			for (const value of collectParameterValues(parameters)) {
				const key = parameterValueKey(value);
				if (!marks.has(key)) trusted.add(key);
			}
			onParameters(parameters as INode['parameters'] | undefined);
		},
		{ immediate: true, flush: 'sync' },
	);
	watch(() => node.value?.parameters, onParameters, { flush: 'sync' });

	const message = computed(() => testWorldValuesMessage(i18n, testWorldValues.value));

	return { testWorldValues, message, onTestWorldList };
}
