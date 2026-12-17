<script setup lang="ts">
import omit from 'lodash/omit';
import ResourceScopeMenu from '@/app/components/forms/ResourceScopeMenu.vue';
import {
	parseResourceOwnership,
	type ResourceOwnership,
} from '@/app/components/forms/resourceOwnership';
import CredentialCard from '../components/CredentialCard.vue';
import EmptySharedSectionActionBox from '@/features/core/folders/components/EmptySharedSectionActionBox.vue';
import ResourcesListLayout from '@/app/components/layouts/ResourcesListLayout.vue';
import {
	RESOURCE_LIST_COLUMN_WIDTH,
	RESOURCE_LIST_SORT_OPTIONS,
	type ResourceListColumn,
	useResourceListColumns,
} from '@/app/components/layouts/resourceListColumns';
import ResourcesListEmptyState from '@/app/components/layouts/ResourcesListEmptyState.vue';
import type { BaseFilters, Resource } from '@/Interface';
import type { ICredentialsResponse, ICredentialTypeMap } from '../credentials.types';
import ProjectHeader from '@/features/collaboration/projects/components/ProjectHeader.vue';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { usePrefetchModals } from '@/app/composables/usePrefetchModals';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { CREDENTIAL_EDIT_MODAL_KEY, CREDENTIAL_SELECT_MODAL_KEY } from '../credentials.constants';
import { EnterpriseEditionFeature } from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useExternalSecretsStore } from '@/features/integrations/externalSecrets.ee/externalSecrets.ee.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { listenForModalChanges, useUIStore } from '@/app/stores/ui.store';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import { isCredentialsResource } from '@/app/utils/typeGuards';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import pickBy from 'lodash/pickBy';
import type { ICredentialType, ICredentialsDecrypted } from 'n8n-workflow';
import { CREDENTIAL_EMPTY_VALUE } from 'n8n-workflow';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router';
import { useCredentialsStore } from '../credentials.store';
import { useEnvironmentsStore } from '@/features/settings/environments.ee/environments.store';
import { useDependencies } from '@/app/composables/useDependencies';
import { useInstanceAiCredentialHelp } from '@/features/ai/instanceAi/composables/useInstanceAiCredentialHelp';
import {
	CauseCheckboxFilter,
	useTypeAvailability,
	useTypeAvailabilityPoliciesStore,
} from '@n8n/frontend-module-type-availability-policies';
import {
	CREDENTIAL_TYPE_USABILITY_REASONS,
	parseCredentialTypeUsabilityReasons,
	useCredentialTypeUsability,
	type CredentialTypeUsabilityReason,
} from '../composables/useCredentialTypeUsability';

import { N8nCheckbox, N8nInputLabel } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useCanReceiveShares } from '@/features/collaboration/projects/composables/useCanReceiveShares';
const props = defineProps<{
	credentialId?: string;
}>();

const credentialsStore = useCredentialsStore();
const nodeTypesStore = useNodeTypesStore();
const uiStore = useUIStore();

usePrefetchModals([CREDENTIAL_SELECT_MODAL_KEY, CREDENTIAL_EDIT_MODAL_KEY]);
const sourceControlStore = useSourceControlStore();
const externalSecretsStore = useExternalSecretsStore();
const projectsStore = useProjectsStore();

// Credentials-list credential help (shared with the new-credential dialog): opens
// Instance AI in a new tab asking about the credential alone.
const instanceAiCredentialHelp = useInstanceAiCredentialHelp();
const { fetchDependencyCounts } = useDependencies();

const documentTitle = useDocumentTitle();
const route = useRoute();
const router = useRouter();
const telemetry = useTelemetry();
const i18n = useI18n();
const resourceListColumns = useResourceListColumns();

const listColumns = computed<ResourceListColumn[]>(() => [
	resourceListColumns.name(),
	{
		key: 'type',
		label: i18n.baseText('resourcesList.column.type'),
		width: RESOURCE_LIST_COLUMN_WIDTH.medium,
		priority: 2,
	},
	// Credentials show a project badge without a folder path, so a medium column fits.
	{ ...resourceListColumns.location(), width: RESOURCE_LIST_COLUMN_WIDTH.medium, priority: 3 },
	resourceListColumns.updated(),
	resourceListColumns.created(),
	resourceListColumns.dependencies(),
	resourceListColumns.actions(),
]);
const overview = useProjectPages();

const USABILITY_REASON_LABEL_KEY: Record<CredentialTypeUsabilityReason, BaseTextKey> = {
	typeRestricted: 'credentials.filters.cannotBeUsed.typeRestricted',
	nodesRestricted: 'credentials.filters.cannotBeUsed.nodesRestricted',
};

type Filters = BaseFilters & {
	type?: string[];
	setupNeeded?: boolean;
	cannotBeUsed?: CredentialTypeUsabilityReason[];
	externalSecretsStore?: string;
	/** On Overview: All, Mine (my Personal project) or Shared with me. */
	ownership?: ResourceOwnership;
};
const updateFilter = (state: Filters) => {
	// `pickBy` drops the empty string of an empty selection.
	const query = pickBy({ ...state, cannotBeUsed: state.cannotBeUsed?.join(',') });
	void router.replace({ query: query as LocationQueryRaw });
};

const onSearchUpdated = (search: string) => {
	updateFilter({ ...filters.value, search });
};

const filters = ref<Filters>({
	// Old links use `sharedWithMe=true`. It becomes `ownership` below.
	...omit(route.query, 'sharedWithMe'),
	setupNeeded: route.query.setupNeeded?.toString() === 'true',
	ownership: parseResourceOwnership(route.query.ownership, route.query.sharedWithMe?.toString()),
	cannotBeUsed: parseCredentialTypeUsabilityReasons(route.query.cannotBeUsed),
	...(route.query.externalSecretsStore
		? { externalSecretsStore: route.query.externalSecretsStore.toString() }
		: {}),
} as Filters);
// The list loads on mount. Until then the store can still hold the credentials of another page.
const loading = ref(true);

const needsSetup = (credential: ICredentialsResponse): boolean => {
	// Private (resolvable) credentials store their connection data per-user via a
	// resolver, so their own `data` is always empty and they never need setup.
	if (credential.isResolvable) return false;

	const dataObject = credential.data as unknown as ICredentialsDecrypted['data'];
	if (!dataObject) return false;

	if (Object.keys(dataObject).length === 0) return true;

	return Object.values(dataObject).every((value) => !value || value === CREDENTIAL_EMPTY_VALUE);
};

const typeAvailabilityPoliciesStore = useTypeAvailabilityPoliciesStore();
const { fromCredentialRestriction } = useCredentialTypeUsability();

// The server judges a project list by that project, and other lists by each home project.
const listedProject = computed(() => {
	const { projectId } = route?.params ?? {};
	if (typeof projectId !== 'string') return undefined;
	const { currentProject } = projectsStore;
	return {
		id: projectId,
		type: currentProject?.id === projectId ? currentProject.type : undefined,
	};
});

const allCredentials = computed<Resource[]>(() =>
	credentialsStore.allCredentials.map((credential) => ({
		resourceType: 'credential',
		id: credential.id,
		name: credential.name,
		description: credential.description,
		value: '',
		updatedAt: credential.updatedAt,
		createdAt: credential.createdAt,
		homeProject: credential.homeProject,
		scopes: credential.scopes,
		sharedWithProjects: credential.sharedWithProjects,
		readOnly: !getResourcePermissions(credential.scopes).credential.update,
		needsSetup: needsSetup(credential),
		isGlobal: credential.isGlobal,
		isResolvable: credential.isResolvable,
		connectedByMe: credential.connectedByMe,
		type: credential.type,
		...restrictionOf(credential),
	})),
);

function restrictionOf(credential: ICredentialsResponse) {
	const restriction = credentialsStore.restrictionsById[credential.id];
	if (!typeAvailabilityPoliciesStore.isEnabled || !restriction) return {};
	return {
		restriction: fromCredentialRestriction(restriction),
		restrictionProject: listedProject.value ?? credential.homeProject ?? undefined,
	};
}

const allCredentialTypes = computed<ICredentialType[]>(() => credentialsStore.allCredentialTypes);

const credentialTypesById = computed<ICredentialTypeMap>(
	() => credentialsStore.credentialTypesById,
);

const readOnlyEnv = computed(() => sourceControlStore.preferences.branchReadOnly);

const projectPermissions = computed(() =>
	getResourcePermissions(
		projectsStore.currentProject?.scopes ?? projectsStore.personalProject?.scopes,
	),
);

const personalProject = computed<Project | null>(() => {
	return projectsStore.personalProject;
});

const showSecretStoreFilter = computed(() => {
	return (
		!!route.query.externalSecretsStore && externalSecretsStore.isEnterpriseExternalSecretsEnabled
	);
});

const setRouteCredentialId = (credentialId?: string) => {
	void router.replace({ params: { credentialId }, query: route.query });
};

const refreshCredentials = () => {
	void credentialsStore.fetchAllCredentials({
		projectId: route?.params?.projectId as string | undefined,
		includeScopes: true,
		includeRestrictions: typeAvailabilityPoliciesStore.isEnabled,
		externalSecretsStore: filters.value.externalSecretsStore,
	});
};

const addCredential = () => {
	setRouteCredentialId('create');
	telemetry.track('User clicked add cred button', {
		source: 'Creds list',
	});
};

listenForModalChanges({
	store: uiStore,
	onModalClosed(modalName) {
		if ([CREDENTIAL_SELECT_MODAL_KEY, CREDENTIAL_EDIT_MODAL_KEY].includes(modalName as string)) {
			void router.replace({ params: { credentialId: '' }, query: route.query });
		}
		if (modalName === CREDENTIAL_EDIT_MODAL_KEY && credentialsStore.pendingOAuthRefresh) {
			credentialsStore.pendingOAuthRefresh = false;
			refreshCredentials();
		}
	},
});

const onFilter = (resource: Resource, newFilters: BaseFilters, matches: boolean): boolean => {
	if (!isCredentialsResource(resource)) return false;
	const filtersToApply = newFilters as Filters;

	if (filtersToApply.search) {
		const searchString = filtersToApply.search.toLowerCase();
		const matchesTypeDisplayName =
			credentialTypesById.value[resource.type]?.displayName.toLowerCase().includes(searchString) ??
			false;

		matches = matches || matchesTypeDisplayName;
	}

	// Re-apply homeProject because the search OR above can override the project check in ResourcesListLayout.
	if (filtersToApply.homeProject) {
		matches = matches && resource.homeProject?.id === filtersToApply.homeProject;
	}

	if (overview.isOverviewSubPage && filtersToApply.ownership === 'mine') {
		matches = matches && resource.homeProject?.id === projectsStore.personalProject?.id;
	}

	if (filtersToApply.type && filtersToApply.type.length > 0) {
		matches = matches && filtersToApply.type.includes(resource.type);
	}

	if (filtersToApply.setupNeeded) {
		matches = matches && resource.needsSetup;
	}

	if (typeAvailabilityPoliciesStore.isEnabled && filtersToApply.cannotBeUsed?.length) {
		const reason = resource.restriction?.reason;
		matches = matches && !!reason && filtersToApply.cannotBeUsed.includes(reason);
	}

	return matches;
};

const maybeCreateCredential = () => {
	if (props.credentialId === 'create') {
		if (projectPermissions.value.credential.create) {
			// Modal data persists across opens, so clear the instance-only preset.
			uiStore.openModalWithData({ name: CREDENTIAL_SELECT_MODAL_KEY, data: {} });
		} else {
			void router.replace({ name: VIEWS.HOMEPAGE });
		}
	}
};

const maybeEditCredential = async () => {
	if (!!props.credentialId && props.credentialId !== 'create') {
		const credential = credentialsStore.getCredentialById(props.credentialId);
		const credentialPermissions = getResourcePermissions(credential?.scopes).credential;
		if (!credential) {
			return await router.replace({
				name: VIEWS.ENTITY_NOT_FOUND,
				params: { entityType: 'credential' },
			});
		}

		if (credentialPermissions.update || credentialPermissions.read) {
			uiStore.openExistingCredential(props.credentialId, {
				instanceAiCredentialHelp: instanceAiCredentialHelp(),
			});
			return;
		}

		return await router.replace({
			name: VIEWS.ENTITY_UNAUTHORIZED,
			params: { entityType: 'credential' },
		});
	}
};

const initialize = async () => {
	loading.value = true;
	const isVarsEnabled =
		useSettingsStore().isEnterpriseFeatureEnabled[EnterpriseEditionFeature.Variables];

	const loadPromises = [
		credentialsStore.fetchAllCredentials({
			projectId: route?.params?.projectId as string | undefined,
			includeScopes: true,
			onlySharedWithMe:
				overview.isSharedSubPage ||
				(overview.isOverviewSubPage && filters.value.ownership === 'sharedWithMe'),
			// a credential shared with all users and projects belongs in every
			// project list, the personal one included
			includeGlobal: true,
			includeRestrictions: typeAvailabilityPoliciesStore.isEnabled,
			externalSecretsStore: filters.value.externalSecretsStore,
		}),
		credentialsStore.fetchCredentialTypes(false),
		nodeTypesStore.loadNodeTypesIfNotLoaded(),
		isVarsEnabled ? useEnvironmentsStore().fetchAllVariables() : Promise.resolve(), // for expression resolution
	];

	await Promise.all(loadPromises);
	maybeCreateCredential();
	await maybeEditCredential();
	loading.value = false;

	// Fire-and-forget: fetch which workflows use these credentials
	const credentialIds = credentialsStore.allCredentials.map((c) => c.id);
	void fetchDependencyCounts(credentialIds, 'credential');
};

credentialsStore.$onAction(({ name, after }) => {
	if (name === 'createNewCredential' || name === 'updateCredential') {
		after(() => {
			refreshCredentials();
		});
	}
});

sourceControlStore.$onAction(({ name, after }) => {
	if (name !== 'pullWorkfolder') return;
	after(() => {
		void initialize();
	});
});

watch(() => route?.params?.projectId, initialize);

// A new credential goes to this project, so the new credential picker reads its policy.
useTypeAvailability(() => {
	const { projectId } = route?.params ?? {};
	return typeof projectId === 'string' ? projectId : projectsStore.personalProject?.id;
});

watch(
	() => props.credentialId,
	() => {
		maybeCreateCredential();
		void maybeEditCredential();
	},
);

// Watch for changes to externalSecretsStore filter and refetch data
// since this is a backend filter that affects what credentials are returned
watch(
	() => filters.value.externalSecretsStore,
	async (newValue, oldValue) => {
		// Only refetch if the filter actually changed (not on initial mount)
		if (newValue !== oldValue && (newValue !== undefined || oldValue !== undefined)) {
			void initialize();
		}
	},
);

// "Shared with me" is a backend filter too, so a change to or from it loads the list again.
watch(
	() => filters.value.ownership,
	(newValue, oldValue) => {
		if ((newValue === 'sharedWithMe') !== (oldValue === 'sharedWithMe')) void initialize();
	},
);

// The scope menu sets the ownership and project filters together.
const onScopeChange = (scope: { ownership: ResourceOwnership; homeProject: string }) => {
	filters.value = { ...filters.value, ...scope };
};

// Home shows the scope menu when there is more than one scope to pick: the user has team
// projects, or a link opened the shared items.
const { canReceiveShares } = useCanReceiveShares();
const showScopeMenu = computed(
	() =>
		overview.isOverviewSubPage &&
		(projectsStore.myProjects.some((project) => project.type === ProjectTypes.Team) ||
			canReceiveShares.value ||
			!!filters.value.ownership),
);

watch(
	() => filters.value.homeProject,
	(homeProject) => {
		if (homeProject && filters.value.ownership) {
			filters.value = { ...filters.value, ownership: '' };
		}
	},
);

onMounted(() => {
	documentTitle.set(i18n.baseText('credentials.heading'));
});
</script>

<template>
	<ResourcesListLayout
		ref="layout"
		:sort-options="RESOURCE_LIST_SORT_OPTIONS"
		v-model:filters="filters"
		resource-key="credentials"
		:resources="allCredentials"
		:initialize="initialize"
		:additional-filters-handler="onFilter"
		:type-props="{ itemSize: 54 }"
		:list-columns="listColumns"
		:scope-keys="showScopeMenu ? ['ownership', 'homeProject'] : []"
		:loading="loading"
		:disabled="readOnlyEnv || !projectPermissions.credential.create"
		@update:filters="updateFilter"
		@update:search="onSearchUpdated"
	>
		<template #header>
			<ProjectHeader main-button="credential" />
		</template>
		<template #default="{ data }">
			<CredentialCard
				data-test-id="resources-list-item"
				:data="data"
				:read-only="data.readOnly"
				:needs-setup="data.needsSetup"
				@click="setRouteCredentialId"
				@connected="refreshCredentials"
			/>
		</template>
		<template #filters="{ setKeyValue }">
			<div class="mb-s">
				<N8nInputLabel
					:label="i18n.baseText('credentials.filters.type')"
					:bold="false"
					size="small"
					color="text-base"
					class="mb-3xs"
				/>
				<N8nSelect
					ref="typeInput"
					:model-value="filters.type"
					size="medium"
					multiple
					filterable
					data-test-id="credential-filter-type"
					:class="$style['type-input']"
					@update:model-value="setKeyValue('type', $event)"
				>
					<N8nOption
						v-for="credentialType in allCredentialTypes"
						:key="credentialType.name"
						:value="credentialType.name"
						:label="credentialType.displayName"
					/>
				</N8nSelect>
			</div>
			<div class="mb-s">
				<N8nInputLabel
					:label="i18n.baseText('credentials.filters.status')"
					:bold="false"
					size="small"
					color="text-base"
					class="mb-3xs"
				/>

				<N8nCheckbox
					:label="i18n.baseText('credentials.filters.setup')"
					data-test-id="credential-filter-setup-needed"
					:model-value="filters.setupNeeded"
					@update:model-value="setKeyValue('setupNeeded', $event)"
				>
				</N8nCheckbox>
				<CauseCheckboxFilter
					v-if="typeAvailabilityPoliciesStore.isEnabled"
					class="mt-2xs"
					:model-value="filters.cannotBeUsed ?? []"
					:causes="CREDENTIAL_TYPE_USABILITY_REASONS"
					:label="i18n.baseText('credentials.filters.cannotBeUsed')"
					:cause-label="(reason) => i18n.baseText(USABILITY_REASON_LABEL_KEY[reason])"
					test-id-prefix="credential-filter-cannot-be-used"
					@update:model-value="setKeyValue('cannotBeUsed', $event)"
				/>
			</div>

			<!-- secret store filter is only shown if query parameter is set in url
			 -  needed for handling deletion of enterprise external secrets -->
			<div v-if="showSecretStoreFilter && filters.externalSecretsStore" class="mb-s">
				<N8nInputLabel
					:label="i18n.baseText('credentials.filters.secretStore')"
					:bold="false"
					size="small"
					color="text-base"
					class="mb-3xs"
				/>
				<N8nSelect
					:model-value="filters.externalSecretsStore"
					size="medium"
					disabled
					data-test-id="credential-filter-secret-store"
					:class="$style['type-input']"
				>
					<N8nOption :value="filters.externalSecretsStore" :label="filters.externalSecretsStore" />
				</N8nSelect>
			</div>
		</template>
		<template #scope>
			<ResourceScopeMenu
				v-if="showScopeMenu"
				:ownership="filters.ownership ?? ''"
				:home-project="filters.homeProject ?? ''"
				@update="onScopeChange"
			/>
		</template>
		<template #empty>
			<EmptySharedSectionActionBox
				v-if="overview.isSharedSubPage && personalProject"
				resource-type="credentials"
			/>
			<ResourcesListEmptyState
				v-else
				resource-key="credentials"
				:button-disabled="readOnlyEnv || !projectPermissions.credential.create"
				:disabled-tooltip-text="
					readOnlyEnv ? i18n.baseText('readOnlyEnv.cantAdd.credential') : undefined
				"
				@click:button="addCredential"
			/>
		</template>
	</ResourcesListLayout>
</template>

<style lang="scss" module>
.type-input {
	--select--dropdown--max-width: 265px;
}

.sidebarContainer ul {
	padding: 0 !important;
}
</style>
