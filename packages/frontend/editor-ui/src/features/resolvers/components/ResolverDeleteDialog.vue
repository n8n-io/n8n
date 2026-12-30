<script setup lang="ts">
import { onMounted, ref } from 'vue';
import type { CredentialResolverAffectedWorkflow } from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nSpinner,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { deleteCredentialResolver, getCredentialResolverWorkflows } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import ResolverDeleteConfirmMessage from '@/features/resolvers/components/ResolverDeleteConfirmMessage.vue';

const props = defineProps<{ resolverId: string; resolverName: string; stacked?: boolean }>();
const emit = defineEmits<{ close: []; deleted: [resolverId: string] }>();

const rootStore = useRootStore();
const toast = useToast();
const i18n = useI18n();
const affectedWorkflows = ref<CredentialResolverAffectedWorkflow[]>();
const isDeleting = ref(false);

onMounted(async () => {
	try {
		affectedWorkflows.value = await getCredentialResolverWorkflows(
			rootStore.restApiContext,
			props.resolverId,
		);
	} catch {
		// Show the standard confirmation if the workflow lookup fails.
		affectedWorkflows.value = [];
	}
});

async function deleteResolver() {
	if (!affectedWorkflows.value || isDeleting.value) return;
	isDeleting.value = true;
	try {
		await deleteCredentialResolver(rootStore.restApiContext, props.resolverId);
		toast.showMessage({
			title: i18n.baseText('credentialResolverEdit.deleteSuccess.title'),
			type: 'success',
		});
		emit('deleted', props.resolverId);
	} catch (error) {
		toast.showError(error, i18n.baseText('credentialResolverEdit.error.delete'));
	} finally {
		emit('close');
	}
}
</script>

<template>
	<N8nDialog
		open
		size="small"
		:header="i18n.baseText('credentialResolverEdit.confirmMessage.deleteResolver.headline')"
		:stacked="stacked"
		:close-on-overlay-click="false"
		:show-close-button="!isDeleting"
		@update:open="!$event && !isDeleting && emit('close')"
	>
		<N8nDialogBody>
			<ResolverDeleteConfirmMessage
				v-if="affectedWorkflows"
				:resolver-name="resolverName"
				:affected-workflows="affectedWorkflows"
			/>
			<N8nSpinner v-else />
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton variant="outline" :disabled="isDeleting" @click="emit('close')">
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				variant="destructive"
				:disabled="!affectedWorkflows"
				:loading="isDeleting"
				@click="deleteResolver"
			>
				{{
					i18n.baseText('credentialResolverEdit.confirmMessage.deleteResolver.confirmButtonText')
				}}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>
