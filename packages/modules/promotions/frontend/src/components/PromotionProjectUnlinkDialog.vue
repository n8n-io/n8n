<script setup lang="ts">
import { N8nAlertDialog, N8nCallout } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { computed, ref } from 'vue';

import { isOpenReviewsError } from '../promotionErrors';
import {
	unlinkProjectFromPromotionEnvironment,
	type PromotionEnvironmentProject,
	type PromotionEnvironmentSummary,
} from '../promotionsSettings.api';
import PromotionOpenInboxButton from './PromotionOpenInboxButton.vue';

const props = defineProps<{
	open: boolean;
	environment: PromotionEnvironmentSummary;
	project: PromotionEnvironmentProject;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	unlinked: [];
	/** Emitted on close after a failed unlink, because the link can have changed on the server. */
	outdated: [];
}>();

const i18n = useI18n();
const rootStore = useRootStore();

const isSubmitting = ref(false);
const requestError = ref<string>();
const reviewsBlock = ref(false);
const unlinkFailed = ref(false);

const isPromote = computed(() => props.environment.direction === 'promote');
const names = computed(() => ({
	project: props.project.name,
	environment: props.environment.name,
}));

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	emit('update:open', false);
	if (unlinkFailed.value) emit('outdated');
}

async function unlink() {
	if (isSubmitting.value) return;
	isSubmitting.value = true;
	requestError.value = undefined;
	try {
		await unlinkProjectFromPromotionEnvironment(
			rootStore.publicApiContext,
			props.environment.id,
			props.project.id,
		);
		unlinkFailed.value = false;
		emit('unlinked');
	} catch (error) {
		unlinkFailed.value = true;
		requestError.value = getErrorMessage(error);
		reviewsBlock.value = isOpenReviewsError(error);
	} finally {
		isSubmitting.value = false;
	}
}
</script>

<template>
	<N8nAlertDialog
		:open="open"
		:title="
			i18n.baseText('settings.promotions.projectEnvironments.removeProject.dialog.title', {
				interpolate: names,
			})
		"
		:description="
			i18n.baseText(
				isPromote
					? 'settings.promotions.projectEnvironments.removeProject.dialog.description.promote'
					: 'settings.promotions.projectEnvironments.removeProject.dialog.description.apply',
				{ interpolate: names },
			)
		"
		:action-label="
			i18n.baseText('settings.promotions.projectEnvironments.removeProject.dialog.confirm')
		"
		:cancel-label="i18n.baseText('generic.cancel')"
		:loading="isSubmitting"
		size="medium"
		data-test-id="promotion-project-unlink-dialog"
		@action="unlink"
		@update:open="onOpenChange"
	>
		<template #default>
			<div :class="$style.body">
				<N8nCallout theme="info" role="note">
					{{
						i18n.baseText(
							isPromote
								? 'settings.promotions.projectEnvironments.otherInstance.promote'
								: 'settings.promotions.projectEnvironments.otherInstance.apply',
							{ interpolate: names },
						)
					}}
				</N8nCallout>
				<N8nCallout
					v-if="requestError"
					theme="danger"
					data-test-id="promotion-project-unlink-error"
				>
					{{ requestError }}
					<template v-if="reviewsBlock" #trailingContent>
						<PromotionOpenInboxButton />
					</template>
				</N8nCallout>
			</div>
		</template>
	</N8nAlertDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}
</style>
