<script lang="ts" setup>
import { useI18n } from '@n8n/i18n';
import { injectNDVStore } from '@/features/ndv/shared/ndv.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { isPresent } from '@/app/utils/typesUtils';
import type { IConnectedNode, INodeTypeDescription } from 'n8n-workflow';
import { computed } from 'vue';
import NodeIcon from '@/app/components/NodeIcon.vue';
import { truncate } from '@n8n/utils/string/truncate';

import { N8nCombobox2, type ComboboxOptionBase, type IconName } from '@n8n/design-system';

// The closed combobox draws the leading slot only when the item has an icon.
// The slot draws the node icon. This name stays hidden.
const NODE_LIST_ICON: IconName = 'box';

type InputNodeOption = ComboboxOptionBase & {
	nodeDisabled: boolean;
	nodeType: INodeTypeDescription | null;
	titleText: string;
	detail: string;
};

type Props = {
	nodes: IConnectedNode[];
	modelValue: string | null;
};

const props = defineProps<Props>();

const emit = defineEmits<{
	'update:model-value': [value: string];
}>();

const i18n = useI18n();
const workflowDocumentStore = injectWorkflowDocumentStore();
const nodeTypesStore = useNodeTypesStore();
const ndvStore = injectNDVStore();

const inputNodes = computed(
	() =>
		props.nodes
			?.map((node) => {
				const fullNode = workflowDocumentStore?.value?.getNodeByName(node.name) ?? null;
				if (!fullNode) return null;

				return {
					node: fullNode,
					type: nodeTypesStore.getNodeType(fullNode.type, fullNode.typeVersion),
					depth: node.depth,
				};
			})
			.filter(isPresent) ?? [],
);

const activeNode = computed(() => ndvStore.value.activeNode);

const activeNodeType = computed(() => {
	const node = activeNode.value;
	if (!node) return null;

	return nodeTypesStore.getNodeType(node.type, node.typeVersion);
});

const isMultiInputNode = computed(() => {
	const nodeType = activeNodeType.value;
	return nodeType !== null && nodeType.inputs.length > 1;
});

const connectedTo = (nodeName: string) => {
	const connections = ndvStore.value.ndvNodeInputNumber[nodeName];
	if (!connections) return '';
	if (connections.length === 1) {
		return `Input ${ndvStore.value.ndvNodeInputNumber[nodeName]}`;
	}
	return `Inputs ${ndvStore.value.ndvNodeInputNumber[nodeName].join(', ')}`;
};

function getMultipleNodesText(nodeName: string): string {
	if (
		!nodeName ||
		!isMultiInputNode.value ||
		!activeNode.value ||
		!activeNodeType.value?.inputNames
	)
		return '';

	const activeNodeConnections =
		workflowDocumentStore?.value?.connectionsByDestinationNode[activeNode.value.name]?.main ?? [];
	// Collect indexes of connected nodes
	const connectedInputIndexes = activeNodeConnections.reduce((acc: number[], node, index) => {
		if (node?.[0] && node[0].node === nodeName) return [...acc, index];
		return acc;
	}, []);

	// Match connected input indexes to their names specified by active node
	const connectedInputs = connectedInputIndexes.map(
		(inputIndex) => activeNodeType.value?.inputNames?.[inputIndex],
	);

	if (connectedInputs.length === 0) return '';

	return `(${connectedInputs.join(' & ')})`;
}

function title(nodeName: string, length = 30) {
	return truncate(nodeName, length);
}

function subtitle(nodeName: string, depth: number) {
	const multipleNodesText = getMultipleNodesText(nodeName);
	if (multipleNodesText) return multipleNodesText;
	return i18n.baseText('ndv.input.nodeDistance', { adjustToNumber: depth });
}

const inputNodeOptions = computed<InputNodeOption[]>(() =>
	inputNodes.value.map(({ node, type, depth }) => {
		const connectionLabel = connectedTo(node.name);
		return {
			value: node.name,
			label: `${title(node.name)} ${getMultipleNodesText(node.name)}`,
			icon: NODE_LIST_ICON,
			nodeDisabled: Boolean(node.disabled),
			nodeType: type,
			titleText: title(node.name),
			detail: connectionLabel ? connectionLabel : subtitle(node.name, depth),
		};
	}),
);

function inputNodeOption(value: string) {
	return inputNodeOptions.value.find((option) => option.value === value);
}

function onInputNodeChange(value: string | string[] | undefined) {
	if (typeof value === 'string') {
		emit('update:model-value', value);
	}
}
</script>

<template>
	<N8nCombobox2
		:model-value="modelValue ?? undefined"
		:items="inputNodeOptions"
		size="small"
		:placeholder="i18n.baseText('ndv.input.parentNodes')"
		:empty-text="i18n.baseText('ndv.input.noNodesFound')"
		:class="$style.select"
		:content-class="$style.menu"
		data-test-id="ndv-input-select"
		@update:model-value="onInputNodeChange"
	>
		<template #item-leading="{ item, ui }">
			<NodeIcon
				:disabled="inputNodeOption(item.value)?.nodeDisabled"
				:node-type="inputNodeOption(item.value)?.nodeType ?? null"
				:size="14"
				:shrink="false"
				:class="ui.class"
			/>
		</template>
		<template #item-label="{ item }">
			<span
				:class="[
					$style.title,
					{ [$style.titleDisabled]: inputNodeOption(item.value)?.nodeDisabled },
				]"
			>
				{{ inputNodeOption(item.value)?.titleText }}
				<span v-if="inputNodeOption(item.value)?.nodeDisabled"
					>({{ i18n.baseText('node.disabled') }})</span
				>
			</span>
		</template>
		<template #item-trailing="{ item, ui }">
			<span :class="[$style.subtitle, ui.class]">{{ inputNodeOption(item.value)?.detail }}</span>
		</template>
	</N8nCombobox2>
</template>

<style lang="scss" module>
.select {
	--node-input--select--max-width: 224px;
	max-width: var(--node-input--select--max-width);
}

.menu {
	font-size: var(--font-size--2xs);
}

.title {
	color: var(--color--text--shade-1);
	font-weight: var(--font-weight--regular);
}

.titleDisabled {
	color: var(--color--text--tint-1);
}

.subtitle {
	padding-left: var(--spacing--2xs);
	color: var(--color--text--tint-1);
	font-weight: var(--font-weight--regular);
}
</style>
