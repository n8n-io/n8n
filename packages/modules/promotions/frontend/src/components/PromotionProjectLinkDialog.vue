<script setup lang="ts">
import {
	N8nButton,
	N8nCallout,
	N8nCombobox2,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { searchProjects, type ProjectSharingData } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import { computed, nextTick, onMounted, ref, useId, useTemplateRef } from 'vue';

import { isOpenReviewsError } from '../promotionErrors';
import { linkProjectToPromotionEnvironment } from '../promotionsSettings.api';
import PromotionOpenInboxButton from './PromotionOpenInboxButton.vue';

const props = defineProps<{
	open: boolean;
	environmentId: string;
	environmentName: string;
	/** Projects that already have a Promote project environment. */
	linkedProjectIds: string[];
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	linked: [project: { id: string; name: string }];
	/** Emitted on close after a failed link, because the server can have saved it. */
	outdated: [];
}>();

const FIELD_ID = 'promotion-project-link-project';
const FIELD_ERROR_ID = 'promotion-project-link-project-error';

const i18n = useI18n();
const rootStore = useRootStore();
const field = useTemplateRef<{ focusOnInput: () => void }>('field');
const blockedReasonId = useId();

const projects = ref<ProjectSharingData[]>([]);
const isLoadingProjects = ref(true);
const loadFailed = ref(false);
const projectId = ref<string>();
const showFieldError = ref(false);
const requestError = ref<string>();
const isSubmitting = ref(false);
const linkFailed = ref(false);
const reviewsBlock = ref(false);
const listOpen = ref(false);

const description = computed(() =>
	i18n.baseText('settings.promotions.projectEnvironments.link.dialog.description', {
		interpolate: { environment: props.environmentName },
	}),
);

const items = computed(() =>
	projects.value
		.filter(({ id }) => !props.linkedProjectIds.includes(id))
		.map(({ id, name }) => ({ value: id, label: name ?? id }))
		.sort((a, b) => a.label.localeCompare(b.label)),
);

const noProjectLeft = computed(
	() => !isLoadingProjects.value && !loadFailed.value && items.value.length === 0,
);
const canLink = computed(() => !loadFailed.value && !noProjectLeft.value);

const fieldDescribedBy = computed(() => {
	if (showFieldError.value) return FIELD_ERROR_ID;
	return noProjectLeft.value ? blockedReasonId : undefined;
});

onMounted(async () => {
	// shortcut: the unpaged path loads every team project at once, without role, scopes or count;
	// use the server search (search, take) when a large instance shows a slow dialog
	try {
		projects.value = (await searchProjects(rootStore.restApiContext, { type: 'team' })).data;
	} catch {
		loadFailed.value = true;
	} finally {
		isLoadingProjects.value = false;
	}
});

function onProject(value: unknown) {
	projectId.value = typeof value === 'string' ? value : undefined;
	showFieldError.value = false;
	requestError.value = undefined;
}

function close() {
	emit('update:open', false);
	if (linkFailed.value) emit('outdated');
}

function onOpenChange(value: boolean) {
	if (value || isSubmitting.value) return;
	close();
}

// The focus trap focuses the first field, and the combobox opens its list on focus. The list
// would cover the impact text, so focus the dialog itself.
function focusDialogInsteadOfFirstField(event: Event) {
	event.preventDefault();
	if (event.target instanceof HTMLElement) event.target.focus();
}

async function submit() {
	if (isSubmitting.value || !canLink.value) return;
	const project = items.value.find(({ value }) => value === projectId.value);
	if (!project) {
		showFieldError.value = true;
		await nextTick();
		field.value?.focusOnInput();
		// The combobox opens its list on focus, and the list would cover the field error.
		await nextTick();
		listOpen.value = false;
		return;
	}

	isSubmitting.value = true;
	requestError.value = undefined;
	try {
		await linkProjectToPromotionEnvironment(
			rootStore.publicApiContext,
			props.environmentId,
			project.value,
		);
		linkFailed.value = false;
		emit('linked', { id: project.value, name: project.label });
	} catch (error) {
		linkFailed.value = true;
		requestError.value = getErrorMessage(error);
		reviewsBlock.value = isOpenReviewsError(error);
	} finally {
		isSubmitting.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:aria-description="description"
		data-test-id="promotion-project-link-dialog"
		@update:open="onOpenChange"
		@open-auto-focus="focusDialogInsteadOfFirstField"
	>
		<N8nDialogHeader>
			<N8nDialogTitle>
				{{
					i18n.baseText('settings.promotions.projectEnvironments.link.dialog.title', {
						interpolate: { environment: environmentName },
					})
				}}
			</N8nDialogTitle>
		</N8nDialogHeader>

		<N8nDialogBody>
			<form id="promotion-project-link-form" :class="$style.form" @submit.prevent="submit">
				<N8nText color="text-base">{{ description }}</N8nText>
				<div>
					<N8nInputLabel :input-name="FIELD_ID" :label="i18n.baseText('generic.project')">
						<N8nCombobox2
							:id="FIELD_ID"
							ref="field"
							v-model:open="listOpen"
							:model-value="projectId"
							:items="items"
							:loading="isLoadingProjects"
							:disabled="isSubmitting || loadFailed"
							:placeholder="
								i18n.baseText('settings.promotions.projectEnvironments.link.dialog.placeholder')
							"
							:empty-text="
								noProjectLeft
									? i18n.baseText('settings.promotions.projectEnvironments.link.dialog.noProjects')
									: undefined
							"
							aria-required="true"
							:aria-invalid="showFieldError ? 'true' : undefined"
							:aria-describedby="fieldDescribedBy"
							data-test-id="promotion-project-link-select"
							@update:model-value="onProject"
						/>
					</N8nInputLabel>
					<N8nText
						v-if="showFieldError"
						:id="FIELD_ERROR_ID"
						:class="$style.hint"
						size="small"
						color="danger"
					>
						{{
							i18n.baseText('settings.promotions.projectEnvironments.link.dialog.projectRequired')
						}}
					</N8nText>
					<N8nText
						v-else-if="noProjectLeft"
						:id="blockedReasonId"
						:class="$style.hint"
						size="small"
						color="text-light"
					>
						{{ i18n.baseText('settings.promotions.projectEnvironments.link.dialog.noProjects') }}
					</N8nText>
				</div>
				<N8nCallout theme="warning" role="note" data-test-id="promotion-project-link-impact">
					{{ i18n.baseText('settings.promotions.projectEnvironments.link.dialog.impact') }}
				</N8nCallout>
				<N8nCallout
					v-if="loadFailed || requestError"
					:id="loadFailed ? blockedReasonId : undefined"
					theme="danger"
					data-test-id="promotion-project-link-error"
				>
					{{
						loadFailed
							? i18n.baseText('settings.promotions.projectEnvironments.link.error.projects')
							: requestError
					}}
					<template v-if="!loadFailed && reviewsBlock" #trailingContent>
						<PromotionOpenInboxButton />
					</template>
				</N8nCallout>
			</form>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				type="button"
				variant="outline"
				:disabled="isSubmitting"
				data-test-id="promotion-project-link-cancel"
				@click="close"
			>
				{{ i18n.baseText('generic.cancel') }}
			</N8nButton>
			<N8nButton
				type="submit"
				form="promotion-project-link-form"
				:loading="isSubmitting"
				:disabled="!canLink"
				:focusable-when-disabled="!canLink"
				:aria-describedby="canLink ? undefined : blockedReasonId"
				data-test-id="promotion-project-link-confirm"
			>
				{{ i18n.baseText('settings.promotions.projectEnvironments.link.button') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.hint {
	display: block;
	margin-block-start: var(--spacing--4xs);
}
</style>
