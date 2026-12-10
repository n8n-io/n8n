<script setup lang="ts">
import {
	N8nAnimatedHeight,
	N8nButton,
	N8nCount,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import NodeActionsSection from './NodeActionsSection.vue';
import TypeAccessSection from './TypeAccessSection.vue';
import { focusDialogContent } from './focusDialogContent';
import { getNodeActions } from './nodeActions';
import { useRelatedTypeIndex } from './useRelatedTypeIndex';
import { useTypeAccessDialogText } from './useTypeAccessDialogText';
import { ANY_CREDENTIAL_NODE_TYPES } from '../../related-types/relatedTypes.constants';
import { getRelatedTypes } from '../../related-types/relatedTypes';
import type { TypeAccessScope } from '../../policy-access/typeAccessScope';

const { nodeType, scope, projectName } = defineProps<{
	nodeType: string;
	scope: TypeAccessScope;
	projectName?: string;
}>();

const open = defineModel<boolean>('open', { default: false });

const ACTIONS_TAB = 'actions';
const RELATED_TAB = 'related';

const i18n = useI18n();
const { typesLoaded, index, nodeTypeOf, catalogIconOf, nodeLabel, toSections } =
	useRelatedTypeIndex(scope);

const nodeName = computed(() => nodeLabel(nodeType));

const { title, projectNote } = useTypeAccessDialogText(
	'node',
	() => nodeName.value,
	() => projectName,
);

// A project cannot lift what the instance restricts, so its actions stay restricted too.
const actionsNotice = computed(() =>
	projectName !== undefined && scope.isLocked('node', nodeType)
		? i18n.baseText('typeAvailabilityPolicies.projectPolicy.nodeDialog.actions.lockedByInstance', {
				interpolate: { name: nodeName.value },
			})
		: undefined,
);
const sections = computed(() => toSections(getRelatedTypes(nodeType, index.value)));

const actionGroups = computed(() => {
	const node = nodeTypeOf(nodeType);
	return node ? getNodeActions(node) : [];
});
const actionCount = computed(() =>
	actionGroups.value.reduce((count, group) => count + group.actions.length, 0),
);

const relatedCount = computed(() =>
	sections.value.reduce((count, section) => count + section.items.length, 0),
);

const tabs = computed(() => [
	{
		value: ACTIONS_TAB,
		label: i18n.baseText('typeAvailabilityPolicies.nodeDialog.actionsTab'),
	},
	{
		value: RELATED_TAB,
		label: i18n.baseText('typeAvailabilityPolicies.nodeDialog.relatedTab'),
	},
]);

const activeTab = ref(ACTIONS_TAB);
</script>

<template>
	<N8nDialog
		v-model:open="open"
		:header="title"
		size="xlarge"
		data-test-id="node-type-access-dialog"
		@open-auto-focus="focusDialogContent"
	>
		<N8nDialogBody :class="$style.body">
			<N8nText v-if="projectNote" tag="p" size="small" color="text-dark">
				{{ projectNote }}
			</N8nText>
			<TypeAccessSection
				:scope="scope"
				kind="node"
				:heading="i18n.baseText('typeAvailabilityPolicies.nodeDialog.node')"
				:items="[{ name: nodeType, label: nodeName, icon: catalogIconOf(nodeType) }]"
				:node-type-of="nodeTypeOf"
				:icon-size="24"
				data-test-id="node-type-access-node"
			/>

			<N8nTabs
				v-model="activeTab"
				:class="$style.tabs"
				:options="tabs"
				style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs)"
			>
				<template #trailing="{ option }">
					<N8nCount
						v-if="typesLoaded"
						:count="option.value === ACTIONS_TAB ? actionCount : relatedCount"
					/>
				</template>
				<template #content>
					<N8nAnimatedHeight>
						<NodeActionsSection
							v-if="typesLoaded && activeTab === ACTIONS_TAB"
							:groups="actionGroups"
							:node-name="nodeName"
							:access="scope.accessOf('node', nodeType)"
							:options="scope.optionsOf('node', nodeType)"
							:notice="actionsNotice"
							data-test-id="node-type-access-actions"
						/>

						<template v-else-if="typesLoaded">
							<N8nText
								tag="p"
								size="small"
								color="text-dark"
								v-if="ANY_CREDENTIAL_NODE_TYPES.has(nodeType) && scope.canManage('credential')"
								data-test-id="node-type-access-any-credential"
							>
								{{
									i18n.baseText('typeAvailabilityPolicies.nodeDialog.related.anyCredential', {
										interpolate: { name: nodeName },
									})
								}}
							</N8nText>
							<N8nText
								tag="p"
								size="small"
								color="text-dark"
								v-else-if="sections.length === 0"
								data-test-id="node-type-access-empty"
							>
								{{
									i18n.baseText('typeAvailabilityPolicies.nodeDialog.related.empty', {
										interpolate: { name: nodeName },
									})
								}}
							</N8nText>
							<template v-else>
								<N8nText tag="p" size="small" color="text-dark">
									{{
										i18n.baseText('typeAvailabilityPolicies.accessDialog.related.description', {
											interpolate: { name: nodeName },
										})
									}}
								</N8nText>
								<TypeAccessSection
									v-for="section in sections"
									:scope="scope"
									:key="`${nodeType}:${section.kind}`"
									:kind="section.kind"
									:heading="section.heading"
									:items="section.items"
									:node-type-of="nodeTypeOf"
									:data-test-id="`node-type-access-related-${section.kind}`"
								/>
							</template>
						</template>
					</N8nAnimatedHeight>
				</template>
			</N8nTabs>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="solid" data-test-id="node-type-access-done" @click="open = false">
				{{ i18n.baseText('generic.done') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	gap: var(--spacing--sm);
}

// The panel and its parents must be able to shrink, so a long panel scrolls inside the dialog.
.tabs {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-height: 0;
}

// N8nTabs renders the tab list first and the panel last, so the position selects the panel.
.tabs > :last-child:not(:first-child) {
	display: flex;
	flex-direction: column;
	min-height: 0;
}

.tabs > :first-child {
	--n8n-tabs--tab--padding: var(--spacing--4xs) var(--spacing--sm) var(--spacing--xs);
}
</style>
