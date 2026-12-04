<script setup lang="ts">
import {
	appShieldReportSchema,
	appVersionDescriptionSchema,
	appVersionNameSchema,
	type AppPublishPreviewResource,
	type AppShieldReport,
	type AppResponse,
	type AppVersionResponse,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, inject, nextTick, ref, useId, useTemplateRef, watch } from 'vue';

import { getAppPublishPreview, publishApp } from '../../apps.api';
import AppLinkField from './AppLinkField.vue';
import AppPublishResources from './AppPublishResources.vue';
import AppShieldFindings from './AppShieldFindings.vue';
import { APP_SHIELD_FIX_KEY } from './appShieldFix';
import AppProjectAccessNote from './AppProjectAccessNote.vue';

const NAME_MAX_LENGTH = appVersionNameSchema.maxLength ?? 128;
const DESCRIPTION_MAX_LENGTH = appVersionDescriptionSchema.maxLength ?? 2000;

const props = defineProps<{ app: AppResponse; version: AppVersionResponse }>();

const emit = defineEmits<{ updated: [app: AppResponse] }>();

const open = defineModel<boolean>('open', { required: true });

const i18n = useI18n();
const toast = useToast();
const rootStore = useRootStore();

const label = ref('');
const description = ref('');
const busy = ref(false);
const publishResources = ref(true);
const resources = ref<AppPublishPreviewResource[]>([]);
const loadingResources = ref(false);
const resourcesLoadFailed = ref(false);
const publishError = ref<string | null>(null);
const shieldReport = ref<AppShieldReport | null>(null);
const shieldFindings = useTemplateRef<HTMLElement>('shieldFindings');
const fixWithAssistant = inject(APP_SHIELD_FIX_KEY, null);
const shieldSummaryId = useId();
// Versions are immutable, so this version fails the same check again until it is fixed.
// A failed check can pass on a retry, so it keeps publishing available.
const blockedByFindings = computed(
	() => !!shieldReport.value?.findings.some(({ blocking }) => blocking),
);
// A failed check has nothing for the Assistant to fix, so only findings offer the button.
const canFixWithAssistant = computed(() => !!fixWithAssistant?.value && blockedByFindings.value);

const pendingResources = computed(() =>
	resources.value.filter(({ published, hasChanges }) => !published || hasChanges),
);
const showResources = computed(
	() => publishResources.value && (loadingResources.value || pendingResources.value.length > 0),
);
const canPublish = computed(() => appVersionNameSchema.safeParse(label.value).success);

let latestLoad = 0;

async function loadResources() {
	const load = ++latestLoad;
	const versionId = props.version.id;
	loadingResources.value = true;
	resourcesLoadFailed.value = false;
	try {
		const preview = await getAppPublishPreview(
			rootStore.restApiContext,
			props.app.projectId,
			props.app.id,
			versionId,
		);
		if (load === latestLoad) resources.value = preview.resources;
	} catch {
		if (load === latestLoad) {
			resources.value = [];
			resourcesLoadFailed.value = true;
		}
	} finally {
		if (load === latestLoad) loadingResources.value = false;
	}
}

function reset() {
	label.value = props.version.label ?? props.app.name;
	description.value = props.version.description ?? '';
	publishResources.value = true;
	publishError.value = null;
	shieldReport.value = null;
	resources.value = [];
	void loadResources();
}

/** n8n Shield sends its findings in the error `meta` when it blocks a publish. */
function toShieldReport(error: unknown): AppShieldReport | null {
	if (!(error instanceof ResponseError)) return null;
	const parsed = appShieldReportSchema.safeParse(error.meta?.shield);
	return parsed.success ? parsed.data : null;
}

/** Says which checks passed, so a clean result still shows that n8n Shield ran. */
function showShieldPassed(report: AppShieldReport) {
	const tools = report.tools ?? [];
	const below = report.findings.length;
	const parts = [
		tools.length > 0
			? i18n.baseText('apps.shield.passed.withTools', { interpolate: { tools: tools.join(', ') } })
			: i18n.baseText('apps.shield.passed.message'),
		below > 0
			? i18n.baseText('apps.shield.passed.belowThreshold', {
					interpolate: {
						count: String(below),
						threshold: i18n.baseText(`apps.shield.severity.${report.threshold}`),
					},
				})
			: null,
	];
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('apps.shield.passed.title'),
		message: parts.filter((part) => part !== null).join(' '),
	});
}

async function publish() {
	busy.value = true;
	try {
		const result = await publishApp(rootStore.restApiContext, props.app.projectId, props.app.id, {
			versionId: props.version.id,
			label: label.value,
			description: description.value,
			publishResources: publishResources.value,
		});
		emit('updated', result);
		if (result.shield) showShieldPassed(result.shield);
		open.value = false;
	} catch (error) {
		shieldReport.value = toShieldReport(error);
		// The findings render above the form, which can be out of view after the user scrolls down.
		if (shieldReport.value) {
			await nextTick();
			shieldFindings.value?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
		}
		publishError.value =
			error instanceof Error && error.message ? error.message : i18n.baseText('apps.publish.error');
		void loadResources();
	} finally {
		busy.value = false;
	}
}

function fixShieldFindings() {
	const fix = fixWithAssistant?.value;
	if (!fix || !shieldReport.value) return;
	fix(shieldReport.value);
	open.value = false;
}

watch(open, (isOpen) => isOpen && reset(), { immediate: true });
</script>

<template>
	<N8nDialog
		v-model:open="open"
		size="medium"
		:header="i18n.baseText('apps.publish.dialog.title')"
		data-test-id="app-publish-dialog"
	>
		<N8nDialogBody :class="$style.body">
			<div v-if="shieldReport" ref="shieldFindings">
				<AppShieldFindings :report="shieldReport" :summary-id="shieldSummaryId" />
			</div>
			<N8nInputLabel
				:label="i18n.baseText('apps.publish.dialog.name')"
				input-name="app-publish-name"
				required
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-publish-name"
					v-model="label"
					:maxlength="NAME_MAX_LENGTH"
					:disabled="busy"
					data-test-id="app-publish-name"
				/>
				<N8nText :class="$style.counter" size="xsmall" color="text-light">
					{{ label.length }}/{{ NAME_MAX_LENGTH }}
				</N8nText>
			</N8nInputLabel>
			<N8nInputLabel
				:label="i18n.baseText('apps.publish.dialog.description')"
				input-name="app-publish-description"
				size="small"
				color="text-dark"
			>
				<N8nInput
					id="app-publish-description"
					v-model="description"
					type="textarea"
					:rows="4"
					:maxlength="DESCRIPTION_MAX_LENGTH"
					:disabled="busy"
					data-test-id="app-publish-description"
				/>
			</N8nInputLabel>
			<AppLinkField v-if="app.publishedUrl" :url="app.publishedUrl" />
			<AppProjectAccessNote />
			<N8nCheckbox
				v-model="publishResources"
				:label="i18n.baseText('apps.publish.dialog.publishResources')"
				:disabled="busy"
				data-test-id="app-publish-resources"
			/>
			<AppPublishResources
				v-if="showResources"
				:resources="pendingResources"
				:project-id="app.projectId"
				:loading="loadingResources"
			/>
			<N8nCallout
				v-if="resourcesLoadFailed && publishResources"
				theme="warning"
				data-test-id="app-publish-resources-error"
			>
				{{ i18n.baseText('apps.publish.dialog.resources.loadError') }}
			</N8nCallout>
			<N8nCallout
				v-if="publishError && !shieldReport"
				theme="danger"
				data-test-id="app-publish-error"
			>
				{{ publishError }}
			</N8nCallout>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('generic.cancel')"
				:disabled="busy"
				@click="open = false"
			/>
			<N8nTooltip
				:disabled="!blockedByFindings"
				:content="i18n.baseText('apps.shield.publishBlocked')"
				as-child
			>
				<N8nButton
					:variant="canFixWithAssistant ? 'outline' : 'solid'"
					:label="i18n.baseText('apps.publish.publish')"
					:loading="busy"
					:disabled="!canPublish || blockedByFindings"
					:focusable-when-disabled="blockedByFindings"
					:aria-describedby="blockedByFindings ? shieldSummaryId : undefined"
					data-test-id="app-publish-dialog-confirm"
					@click="publish"
				/>
			</N8nTooltip>
			<N8nButton
				v-if="canFixWithAssistant"
				variant="solid"
				icon="sparkles"
				:label="i18n.baseText('apps.shield.fixWithAssistant')"
				data-test-id="app-shield-fix-with-assistant"
				data-attr="app-shield-fix-with-assistant"
				@click="fixShieldFindings"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.counter {
	display: block;
	margin-top: var(--spacing--4xs);
	text-align: right;
}
</style>
