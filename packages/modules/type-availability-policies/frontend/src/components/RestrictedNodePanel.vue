<script setup lang="ts">
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { computed, ref } from 'vue';

import ContactAdminModal from './ContactAdminModal.vue';
import {
	describeNodeTypeRestriction,
	useRestrictionContact,
	type OptionalVerdict,
} from '../composables/useNodeTypeRestriction';

const {
	nodeTypeName,
	restriction,
	showReplace = true,
} = defineProps<{
	nodeTypeName: string;
	restriction?: OptionalVerdict;
	showReplace?: boolean;
}>();

const emit = defineEmits<{ replaceNode: [] }>();

const i18n = useI18n();
const telemetry = useTelemetry();

const isContactAdminOpen = ref(false);

const { copy: contactCopy } = useRestrictionContact(() => restriction);
const description = computed(() =>
	describeNodeTypeRestriction(nodeTypeName, restriction, showReplace ? 'replace' : 'contact'),
);

function replaceNode() {
	telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CLICKED_REPLACE_RESTRICTED_NODE, {
		scope: restriction?.scope ?? null,
		source: 'ndv',
	});
	emit('replaceNode');
}
</script>

<template>
	<div :class="$style.panel" data-test-id="node-restricted-panel">
		<N8nIcon icon="lock" :class="$style.icon" />
		<N8nText size="large" color="text-dark" bold :class="$style.title">
			{{ i18n.baseText('typeAvailabilityPolicies.restrictedNode.title') }}
		</N8nText>
		<N8nText :class="$style.description">{{ description }}</N8nText>
		<div :class="$style.actions">
			<N8nButton
				variant="solid"
				size="small"
				icon="mail"
				data-test-id="node-restricted-contact-admin"
				@click="isContactAdminOpen = true"
			>
				{{ i18n.baseText(contactCopy.action) }}
			</N8nButton>
			<N8nButton
				v-if="showReplace"
				variant="outline"
				size="small"
				icon="arrow-left-right"
				data-test-id="node-restricted-replace"
				@click="replaceNode"
			>
				{{ i18n.baseText('typeAvailabilityPolicies.restrictedNode.replaceNode') }}
			</N8nButton>
		</div>
		<ContactAdminModal
			v-model:open="isContactAdminOpen"
			:type-name="nodeTypeName"
			:audience="contactCopy.audience"
			telemetry-source="ndv"
		/>
	</div>
</template>

<style lang="scss" module>
.panel {
	height: 75%;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--2xs);
	text-align: center;
	line-height: var(--line-height--md);
}

.icon {
	color: var(--color--text--tint-2);
	font-size: var(--font-size--2xl);
}

.title {
	margin-top: var(--spacing--sm);
	margin-bottom: var(--spacing--xs);
}

.description {
	margin-bottom: var(--spacing--2xs);
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
}
</style>
