<script lang="ts" setup>
import type { SecurityCenterAffectedWorkflow } from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{
	/** The workflows that the fix changes: only the published ones for a fix that unpublishes. */
	workflows: SecurityCenterAffectedWorkflow[];
	/** Whether the fix unpublishes the workflows. */
	unpublishesWorkflows: boolean;
	/** What the fix does, from the backend. */
	fixDescription: string;
}>();

const emit = defineEmits<{
	close: [];
	confirm: [];
}>();

const i18n = useI18n();

const unpublishNote = computed(() => {
	const count = props.workflows.length;
	if (!props.unpublishesWorkflows) {
		if (count === 0) return i18n.baseText('settings.securityCenter.fixModal.noAffected');
		return i18n.baseText('settings.securityCenter.fixModal.change', {
			adjustToNumber: count,
			interpolate: { count: String(count) },
		});
	}
	if (count === 0) return i18n.baseText('settings.securityCenter.fixModal.noPublished');
	return i18n.baseText('settings.securityCenter.fixModal.unpublish', {
		adjustToNumber: count,
		interpolate: { count: String(count) },
	});
});

function confirm() {
	emit('confirm');
	emit('close');
}
</script>

<template>
	<N8nDialog :open="true" @update:open="(open: boolean) => !open && emit('close')">
		<N8nDialogHeader>
			<N8nDialogTitle>{{ i18n.baseText('settings.securityCenter.fixModal.title') }}</N8nDialogTitle>
		</N8nDialogHeader>
		<N8nDialogBody>
			<div :class="$style.content" data-test-id="fix-security-rule-modal">
				<!-- Lighter than the title, as the body text of the other dialogs. -->
				<N8nText color="text-base">{{ fixDescription }}</N8nText>
				<N8nText color="text-base" data-test-id="fix-security-rule-modal-note">
					{{ unpublishNote }}
				</N8nText>
				<ul
					v-if="workflows.length > 0"
					:class="$style.list"
					data-test-id="fix-security-rule-modal-list"
				>
					<li v-for="workflow in workflows" :key="workflow.id" :class="$style.row">
						<N8nText color="text-dark" :class="$style.name">{{ workflow.name }}</N8nText>
					</li>
				</ul>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.actions">
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					data-test-id="fix-security-rule-modal-cancel-button"
					@click="emit('close')"
				/>
				<N8nButton
					:label="i18n.baseText('settings.securityCenter.fixModal.confirm')"
					data-test-id="fix-security-rule-modal-confirm-button"
					@click="confirm"
				/>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.list {
	max-height: calc(5 * var(--spacing--2xl));
	overflow-y: auto;
	border: var(--border);
	border-radius: var(--radius);
}

.row {
	padding: var(--spacing--2xs) var(--spacing--sm);

	& + & {
		border-top: var(--border);
	}
}

.name {
	display: block;
	@include utils.utils-ellipsis;
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--xs);
}
</style>
