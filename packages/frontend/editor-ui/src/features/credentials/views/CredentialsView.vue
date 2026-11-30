<script setup lang="ts">
import CredentialCard from '../components/CredentialCard.vue';
import EmptySharedSectionActionBox from '@/features/core/folders/components/EmptySharedSectionActionBox.vue';
import ResourcesListLayout from '@/app/components/layouts/ResourcesListLayout.vue';
import ResourcesListEmptyState from '@/app/components/layouts/ResourcesListEmptyState.vue';
import type { BaseFilters, Resource } from '@/Interface';
import type { ICredentialsResponse, ICredentialTypeMap } from '../credentials.types';
import ProjectHeader from '@/features/collaboration/projects/components/ProjectHeader.vue';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { usePrefetchModals } from '@/app/composables/usePrefetchModals';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { CREDENTIAL_EDIT_MODAL_KEY, CREDENTIAL_SELECT_MODAL_KEY } from '../credentials.constants';
import { EnterpriseEditionFeature, VIEWS } from '@/app/constants';
import { InsightsSummary, useInsightsStore } from '@n8n/frontend-module-insights';
import { useExternalSecretsStore } from '@/features/integrations/externalSecrets.ee/externalSecrets.ee.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { listenForModalChanges, useUIStore } from '@/app/stores/ui.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { isCredentialsResource } from '@/app/utils/typeGuards';
import {
	comparePrefixMatch,
	filterByPrefix,
	getPrefixMatchRank,
} from '@n8n/utils/search/prefix-search';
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

import { N8nCheckbox, N8nInputLabel, N8nOption, N8nSelect } from '@n8n/design-system';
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
const insightsStore = useInsightsStore();
const { fetchDependencyCounts } = useDependencies();

const documentTitle = useDocumentTitle();
const route = useRoute();
const router = useRouter();
const telemetry = useTelemetry();
const i18n = useI18n();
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
	...route.query,
	setupNeeded: route.query.setupNeeded?.toString() === 'true',
	cannotBeUsed: parseCredentialTypeUsabilityReasons(route.query.cannotBeUsed),
	...(route.query.externalSecretsStore
		? { externalSecretsStore: route.query.externalSecretsStore.toString() }
		: {}),
} as Filters);
const loading = ref(false);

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
const typeSearchQuery = ref('');
const filteredCredentialTypes = computed(() =>
	filterByPrefix(
		allCredentialTypes.value,
		typeSearchQuery.value,
		(credentialType) => credentialType.displayName,
	),
);

const onTypeFilter = (query: string) => {
	typeSearchQuery.value = query;
};

const onTypeVisibleChange = (visible: boolean) => {
	if (!visible) typeSearchQuery.value = '';
};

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

const getCredentialSearchTexts = (resource: Resource): Array<string | undefined> => {
	if (!isCredentialsResource(resource)) return [resource.name];
	return [resource.name, credentialTypesById.value[resource.type]?.displayName];
};

const withSearchPrefixRank =
	(fallback: (a: Resource, b: Resource) => number) =>
	(a: Resource, b: Resource): number => {
		const search = filters.value.search;
		if (search) {
			const rankDiff = comparePrefixMatch(
				search,
				getCredentialSearchTexts(a),
				getCredentialSearchTexts(b),
			);
			if (rankDiff !== 0) return rankDiff;
		}
		return fallback(a, b);
	};

const sortFns = {
	lastUpdated: withSearchPrefixRank((a, b) =>
		'updatedAt' in a && 'updatedAt' in b
			? new Date(b.updatedAt ?? '').valueOf() - new Date(a.updatedAt ?? '').valueOf()
			: 0,
	),
	lastCreated: withSearchPrefixRank((a, b) =>
		'createdAt' in a && 'createdAt' in b
			? new Date(b.createdAt ?? '').valueOf() - new Date(a.createdAt ?? '').valueOf()
			: 0,
	),
	nameAsc: withSearchPrefixRank((a, b) =>
		(a.name || '').trim().localeCompare((b.name || '').trim()),
	),
	nameDesc: withSearchPrefixRank((a, b) =>
		(b.name || '').trim().localeCompare((a.name || '').trim()),
	),
};

const onFilter = (resource: Resource, newFilters: BaseFilters, matches: boolean): boolean => {
	if (!isCredentialsResource(resource)) return false;
	const filtersToApply = newFilters as Filters;

	if (filtersToApply.search) {
		matches = getPrefixMatchRank(filtersToApply.search, getCredentialSearchTexts(resource)) !== -1;
	}

	// Re-apply homeProject because the search OR above can override the project check in ResourcesListLayout.
	if (filtersToApply.homeProject) {
		matches = matches && resource.homeProject?.id === filtersToApply.homeProject;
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
			onlySharedWithMe: overview.isSharedSubPage,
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

onMounted(() => {
	documentTitle.set(i18n.baseText('credentials.heading'));
});
</script>

<template>
	<ResourcesListLayout
		ref="layout"
		v-model:filters="filters"
		resource-key="credentials"
		:resources="allCredentials"
		:initialize="initialize"
		:additional-filters-handler="onFilter"
		:sort-fns="sortFns"
		:type-props="{ itemSize: 77 }"
		:loading="loading"
		:disabled="readOnlyEnv || !projectPermissions.credential.create"
		@update:filters="updateFilter"
		@update:search="onSearchUpdated"
	>
		<template #header>
			<ProjectHeader main-button="credential">
				<InsightsSummary
					v-if="overview.isOverviewSubPage && insightsStore.isSummaryEnabled"
					:loading="insightsStore.weeklySummary.isLoading"
					:summary="insightsStore.weeklySummary.state"
					time-range="week"
				/>
			</ProjectHeader>
		</template>
		<template #default="{ data }">
			<CredentialCard
				data-test-id="resources-list-item"
				class="mb-2xs"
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
					:filter-method="onTypeFilter"
					data-test-id="credential-filter-type"
					:class="$style['type-input']"
					@update:model-value="setKeyValue('type', $event)"
					@visible-change="onTypeVisibleChange"
				>
					<N8nOption
						v-for="credentialType in filteredCredentialTypes"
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
		<template #empty>
			<EmptySharedSectionActionBox
				v-if="overview.isSharedSubPage && personalProject"
				:personal-project="personalProject"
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
