<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import {
	N8nPreviewBadge,
	N8nSegmentControl,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createReusableTemplate } from '@vueuse/core';
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';

import CredentialTypesTab from './CredentialTypesTab.vue';
import TypeAccessDialog from './access-dialog/TypeAccessDialog.vue';
import { useInstanceTypeAccessScope } from './useInstanceTypeAccessScope';
import NodeTypesTab from './NodeTypesTab.vue';
import RestrictReviewDialog from '../policy-access/restrict-review/RestrictReviewDialog.vue';
import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import TypeProjectsDialog from './TypeProjectsDialog.vue';
import { useInstancePolicy } from './useInstancePolicy';
import { useTypeAccessDetails } from '../policy-access/useTypeAccessDetails';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import {
	INSTANCE_POLICY_DOCS_URL,
	POLICIES_LANDING_VIEW,
	POLICY_TAB_LABEL_KEY,
} from '../type-availability-policies.constants';
import { TELEMETRY_POLICY_KIND } from '../type-availability-policies.telemetry';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const telemetry = useTelemetry();
const { manageableKinds, entryRouteName } = usePolicyAdminAccess();
const instancePolicy = useInstancePolicy();
const restrictReview = useRestrictReviewStore();
// The tabs sit in the table's toolbar, so a tab with a table renders them there.
const [DefineTabs, ReuseTabs] = createReusableTemplate();

const tabOptions = computed(() =>
	manageableKinds.value.map((kind) => ({
		value: kind,
		label: i18n.baseText(POLICY_TAB_LABEL_KEY[kind]),
	})),
);

// Only one tab renders at a time, so both share this ref.
const tab = useTemplateRef<InstanceType<typeof NodeTypesTab | typeof CredentialTypesTab>>('tab');

const { activeTab, details, openDetails, closeDetails, onDialogCloseAutoFocus } =
	useTypeAccessDetails({
		typeAccess: instancePolicy.typeAccess,
		returnFocus: (name) => tab.value?.returnFocus(name),
		onOpened: ({ kind, name, source, access }) => {
			telemetry.track(TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_TYPE_ACCESS_DIALOG, {
				kind: TELEMETRY_POLICY_KIND[kind],
				type_name: name,
				source,
				current_access: access,
			});
		},
	});

// The type of the active tab whose access by project shows. Another tab closes the dialog.
const projectsOf = ref<{ name: string; label: string } | null>(null);

function openProjects(name: string, label: string) {
	projectsOf.value = { name, label };
}

watch(activeTab, () => {
	projectsOf.value = null;
});

// A user who skips the landing page on the way in goes back to Policies.
const back = computed(() =>
	entryRouteName.value === POLICIES_LANDING_VIEW
		? {
				name: POLICIES_LANDING_VIEW,
				label: i18n.baseText('typeAvailabilityPolicies.instancePolicy.back'),
			}
		: {
				name: VIEWS.SECURITY_SETTINGS,
				label: i18n.baseText('typeAvailabilityPolicies.backToPolicies'),
			},
);

function onBack() {
	void router.push({ name: back.value.name });
}

// A review that is open or still loading when the admin leaves applies nothing.
onBeforeUnmount(() => {
	restrictReview.cancelAll();
});

onMounted(() => {
	documentTitle.set(i18n.baseText('typeAvailabilityPolicies.instancePolicy.title'));
	void instancePolicy.load();
});
</script>

<template>
	<N8nSettingsLayout
		show-back
		full-width
		:back-label="back.label"
		:class="$style.layout"
		data-test-id="instance-policy-view"
		@back="onBack"
	>
		<N8nSettingsPageHeader
			:title="i18n.baseText('typeAvailabilityPolicies.instancePolicy.title')"
			:description="i18n.baseText('typeAvailabilityPolicies.instancePolicy.description')"
			:docs-url="INSTANCE_POLICY_DOCS_URL"
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" data-test-id="instance-policy-preview-badge" />
			</template>
		</N8nSettingsPageHeader>
		<DefineTabs>
			<N8nSegmentControl
				v-model="activeTab"
				:options="tabOptions"
				size="xlarge"
				data-test-id="instance-policy-tabs"
			/>
		</DefineTabs>
		<CredentialTypesTab
			v-if="activeTab === 'credential'"
			ref="tab"
			@open="openDetails"
			@open-projects="openProjects"
		>
			<template #toolbar-start>
				<ReuseTabs />
			</template>
		</CredentialTypesTab>
		<NodeTypesTab
			v-else-if="activeTab === 'node'"
			ref="tab"
			@open="openDetails"
			@open-projects="openProjects"
		>
			<template #toolbar-start>
				<ReuseTabs />
			</template>
		</NodeTypesTab>
		<TypeAccessDialog
			v-if="details"
			open
			:kind="details.kind"
			:name="details.name"
			:use-scope="useInstanceTypeAccessScope"
			@update:open="closeDetails"
			@close-auto-focus="onDialogCloseAutoFocus"
		/>
		<TypeProjectsDialog
			v-if="projectsOf && activeTab"
			open
			:kind="activeTab"
			:type-name="projectsOf.name"
			:type-label="projectsOf.label"
			@update:open="projectsOf = null"
		/>
		<RestrictReviewDialog scope="instance" :stacked="!!details" />
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout.layout {
	@include settings-subpage.full-width;
}

.layout {
	@include settings-subpage.layout;
}
</style>
