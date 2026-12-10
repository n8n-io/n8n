<script setup lang="ts">
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import {
	N8nIcon,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';

import ProjectPoliciesSection from './ProjectPoliciesSection.vue';
import { useInstancePolicyCounts } from './useInstancePolicyCounts';
import { usePolicyAdminAccess } from '../composables/usePolicyAdminAccess';
import { useProjectPolicies } from '../composables/useProjectPolicies';
import {
	INSTANCE_POLICY_DOCS_URL,
	INSTANCE_POLICY_VIEW,
	POLICIES_LANDING_VIEW,
} from '../type-availability-policies.constants';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const { entryRouteName, canManageProjectPolicies } = usePolicyAdminAccess();
const { counts, load: loadCounts } = useInstancePolicyCounts();
const { projects, load: loadProjects } = useProjectPolicies();

const countsText = computed(() => {
	const loaded = counts.value;
	if (!loaded) return null;
	const parts = (['node', 'credential'] as const).map((kind) => {
		const { restricted, total } = loaded[kind];
		return i18n.baseText(`typeAvailabilityPolicies.landing.${kind}Count`, {
			adjustToNumber: total,
			interpolate: { restricted, total },
		});
	});
	const projectsDecide = loaded.node.optIn + loaded.credential.optIn;
	if (projectsDecide > 0) {
		parts.push(
			i18n.baseText('typeAvailabilityPolicies.landing.projectsDecide', {
				interpolate: { count: projectsDecide },
			}),
		);
	}
	return parts.join(' · ');
});

// With project policies off, the page has no project part, so the description names only the instance.
const description = computed(() =>
	i18n.baseText(
		canManageProjectPolicies.value
			? 'typeAvailabilityPolicies.landing.description'
			: 'typeAvailabilityPolicies.landing.description.instanceOnly',
	),
);

function onBack() {
	void router.push({ name: VIEWS.SECURITY_SETTINGS });
}

function openInstancePolicy() {
	void router.push({ name: INSTANCE_POLICY_VIEW });
}

onMounted(() => {
	// The Policies row skips this page for some users, and a direct link must skip it too.
	if (entryRouteName.value !== POLICIES_LANDING_VIEW) {
		void router.replace({ name: entryRouteName.value });
		return;
	}
	documentTitle.set(i18n.baseText('typeAvailabilityPolicies.landing.title'));
	void loadCounts();
	if (canManageProjectPolicies.value) void loadProjects();
});
</script>

<template>
	<N8nSettingsLayout
		show-back
		:back-label="i18n.baseText('typeAvailabilityPolicies.backToPolicies')"
		:class="$style.layout"
		data-test-id="policies-landing-view"
		@back="onBack"
	>
		<N8nSettingsPageHeader
			:title="i18n.baseText('typeAvailabilityPolicies.landing.title')"
			:description="description"
			:docs-url="INSTANCE_POLICY_DOCS_URL"
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" data-test-id="policies-landing-preview-badge" />
			</template>
		</N8nSettingsPageHeader>
		<N8nSettingsSection
			:title="i18n.baseText('typeAvailabilityPolicies.landing.global')"
			data-test-id="policies-landing-global-section"
		>
			<N8nSettingsRowGroup>
				<!-- The row takes its aria-label from `title`. The `#info` slot replaces only the visible text. -->
				<N8nSettingsRow
					clickable
					:title="i18n.baseText('typeAvailabilityPolicies.instancePolicy.title')"
					data-test-id="policies-landing-instance-row"
					data-attr="policies-landing-instance-row"
					@click="openInstancePolicy"
				>
					<template #visual>
						<N8nIcon icon="globe" color="text-dark" />
					</template>
					<template #info>
						<N8nText bold size="medium" color="text-dark">
							{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.title') }}
						</N8nText>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('typeAvailabilityPolicies.instancePolicy.description') }}
						</N8nText>
						<N8nText
							v-if="countsText"
							size="xsmall"
							color="text-light"
							data-test-id="policies-landing-instance-counts"
						>
							{{ countsText }}
						</N8nText>
					</template>
					<template #action>
						<N8nSettingsRowConfigure :value="i18n.baseText('generic.configure')" />
					</template>
				</N8nSettingsRow>
			</N8nSettingsRowGroup>
		</N8nSettingsSection>
		<ProjectPoliciesSection
			v-if="canManageProjectPolicies && projects"
			:projects="projects"
			@reload="loadProjects"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
@use '../settings-subpage';

.layout {
	@include settings-subpage.layout;
}
</style>
