<script lang="ts" setup>
import { computed, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowConfigure,
	N8nSettingsRowGroup,
	N8nText,
} from '@n8n/design-system';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@n8n/frontend-constants/views';
import {
	canManageCollections,
	useCollectionsAvailability,
} from '@/features/shared/knowledge/useCollectionsAvailability';
import { useIsKnowledgeSandboxConfigured } from '@/features/shared/knowledge/useIsKnowledgeSandboxConfigured';

import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';
import { useContextStore } from '../context.store';
import {
	canManageContextPreferences,
	isContextPreferencesEnabled,
	isContextSkillsEnabled,
} from '../context.utils';
import { useSkillsStore } from '../skills.store';
import { skillNavigationQuery } from '@/features/settings/context/skills.telemetry';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const contextStore = useContextStore();
const skillsStore = useSkillsStore();
const collectionsStore = useCollectionsStore();
const skillsEnabled = isContextSkillsEnabled();
const preferencesEnabled = isContextPreferencesEnabled();
const canManagePreferences = canManageContextPreferences();
const collectionsAvailability = useCollectionsAvailability();
const collectionsEnabled = computed(() => collectionsAvailability.value === 'enabled');
// While the switch is off, admins still open the page to turn it on. Other users see no row.
const showCollectionsSwitchOff = computed(
	() => collectionsAvailability.value === 'switchOff' && canManageCollections(),
);
const sandboxConfigured = useIsKnowledgeSandboxConfigured();
const { showError } = useToast();

const preferenceCount = computed(() =>
	i18n.baseText('settings.context.preferences.count', {
		interpolate: { count: contextStore.count },
		adjustToNumber: contextStore.count,
	}),
);

const skillCount = computed(() =>
	i18n.baseText('settings.context.skills.count', {
		interpolate: { count: skillsStore.count },
		adjustToNumber: skillsStore.count,
	}),
);

const collectionStatus = computed(() =>
	sandboxConfigured.value
		? i18n.baseText('settings.context.collections.count', {
				interpolate: { count: collectionsStore.count },
				adjustToNumber: collectionsStore.count,
			})
		: i18n.baseText('settings.context.collections.sandboxOff.status'),
);

async function openSkills() {
	await router.push({
		name: VIEWS.SETTINGS_CONTEXT_SKILLS,
		query: skillNavigationQuery('context_settings'),
	});
}

async function openPreferences() {
	await router.push({ name: VIEWS.SETTINGS_CONTEXT_PREFERENCES });
}

async function openCollections() {
	await router.push({ name: VIEWS.SETTINGS_CONTEXT_COLLECTIONS });
}

/** Each row reports its own failure: it would otherwise show a zero as though it were real. */
async function loadCount(fetchCount: () => Promise<unknown>, errorKey: BaseTextKey) {
	try {
		await fetchCount();
	} catch (error) {
		showError(error, i18n.baseText(errorKey));
	}
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.context.title'));
	await Promise.all([
		preferencesEnabled &&
			loadCount(
				async () => await contextStore.fetchPreferenceCount(),
				'settings.context.preferences.error.load',
			),
		skillsEnabled &&
			loadCount(
				async () => await skillsStore.fetchSkillCount(),
				'settings.context.skills.error.load',
			),
		collectionsEnabled.value &&
			sandboxConfigured.value &&
			loadCount(
				async () => await collectionsStore.fetchCollections(),
				'settings.context.collections.error.load',
			),
	]);
});
</script>

<template>
	<N8nSettingsLayout :class="$style.layout" data-test-id="settings-context-view">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.context.title')"
			:description="i18n.baseText('settings.context.description')"
			:show-docs-link="false"
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" />
			</template>
		</N8nSettingsPageHeader>

		<N8nSettingsRowGroup>
			<N8nSettingsRow
				v-if="preferencesEnabled || canManagePreferences"
				clickable
				:title="i18n.baseText('settings.context.preferences.title')"
				:description="i18n.baseText('settings.context.preferences.subtitle')"
				data-test-id="settings-context-preferences-row"
				@click="openPreferences"
			>
				<template #action>
					<N8nSettingsRowConfigure
						:value="
							preferencesEnabled
								? preferenceCount
								: i18n.baseText('settings.context.preferences.disabled.status')
						"
					/>
				</template>
			</N8nSettingsRow>

			<N8nSettingsRow
				v-if="skillsEnabled"
				clickable
				:title="i18n.baseText('settings.context.skills.title')"
				:description="i18n.baseText('settings.context.skills.subtitle')"
				data-test-id="settings-context-skills-row"
				@click="openSkills"
			>
				<template #action>
					<N8nSettingsRowConfigure :value="skillCount" />
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				v-else
				:title="i18n.baseText('settings.context.skills.title')"
				:description="i18n.baseText('settings.context.skills.disabled.description')"
				data-test-id="settings-context-skills-row"
			>
				<template #action>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.context.skills.disabled.status') }}
					</N8nText>
				</template>
			</N8nSettingsRow>

			<N8nSettingsRow
				v-if="collectionsEnabled"
				clickable
				:title="i18n.baseText('settings.context.collections.title')"
				:description="i18n.baseText('settings.context.collections.subtitle')"
				data-test-id="settings-context-collections-row"
				@click="openCollections"
			>
				<template #action>
					<N8nSettingsRowConfigure :value="collectionStatus" />
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				v-else-if="showCollectionsSwitchOff"
				clickable
				:title="i18n.baseText('settings.context.collections.title')"
				:description="i18n.baseText('settings.context.collections.subtitle')"
				data-test-id="settings-context-collections-row"
				@click="openCollections"
			>
				<template #action>
					<N8nSettingsRowConfigure
						:value="i18n.baseText('settings.context.collections.switchOff.status')"
					/>
				</template>
			</N8nSettingsRow>
			<N8nSettingsRow
				v-else-if="collectionsAvailability === 'agentsOff'"
				:title="i18n.baseText('settings.context.collections.title')"
				:description="i18n.baseText('settings.context.collections.agentsOff.description')"
				data-test-id="settings-context-collections-row"
			>
				<template #action>
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('settings.context.collections.agentsOff.status') }}
					</N8nText>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
/* Collapse the layout's own top inset; the settings shell already pads the page top. */
.layout {
	padding-top: 0;
}
</style>
