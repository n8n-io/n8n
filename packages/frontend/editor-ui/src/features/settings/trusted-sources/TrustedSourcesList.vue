<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nHeading,
	N8nPreviewBadge,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nText,
} from '@n8n/design-system';
import { N8nDataTableServer } from '@n8n/design-system/legacy';
import type { TableHeader } from '@n8n/design-system/legacy';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { VIEWS } from '@/app/constants';

import TrustedSourceCreateDialog from './TrustedSourceCreateDialog.vue';
import TrustedSourceStatus from './TrustedSourceStatus.vue';
import { useTrustedSourcesStore } from './trusted-sources.store';
import type { TrustedSource } from './trusted-sources.types';
import { TRUSTED_SOURCE_SURFACES, enabledSurfaces, holdsSsoLogin } from './trusted-sources.utils';

const i18n = useI18n();
const router = useRouter();
const documentTitle = useDocumentTitle();
const store = useTrustedSourcesStore();
const { showError } = useToast();
const { next: nextLoad } = useLatestFetch();
const rbacStore = useRBACStore();

const canCreate = computed(() => rbacStore.hasScope('trustedSource:create'));
const showCreateDialog = ref(false);

async function onCreated(source: TrustedSource) {
	showCreateDialog.value = false;
	await openSource(source);
}

const loadFailed = ref(false);
const apiUnavailable = ref(false);

const showEmptyState = computed(
	() =>
		!store.isLoading && !loadFailed.value && !apiUnavailable.value && store.sources.length === 0,
);

const surfaceLabel = (id: string) => {
	const surface = TRUSTED_SOURCE_SURFACES.find((item) => item.id === id);
	return surface ? i18n.baseText(surface.tagKey) : id;
};

const headers = computed<Array<TableHeader<TrustedSource>>>(() => [
	{
		title: i18n.baseText('settings.trustedSources.column.name'),
		key: 'name',
		minWidth: 200,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.column.type'),
		key: 'type',
		width: 100,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.column.issuer'),
		key: 'issuer',
		minWidth: 220,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.column.managedBy'),
		key: 'managedBy',
		width: 130,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.column.status'),
		key: 'status',
		width: 140,
		disableSort: true,
	},
	{
		title: i18n.baseText('settings.trustedSources.column.surfaces'),
		key: 'surfaces',
		minWidth: 220,
		disableSort: true,
		value: (row) => enabledSurfaces(row).join(','),
	},
]);

async function load() {
	const isLatest = nextLoad();
	try {
		await store.fetchSources();
		if (isLatest()) {
			loadFailed.value = false;
			apiUnavailable.value = false;
		}
	} catch (error) {
		if (!isLatest()) return;
		loadFailed.value = true;
		if (error instanceof ResponseError && error.httpStatusCode === 404) {
			apiUnavailable.value = true;
			return;
		}
		showError(error, i18n.baseText('settings.trustedSources.loadError'));
	}
}

async function openSource(source: TrustedSource) {
	await router.push({ name: VIEWS.TRUSTED_SOURCE_DETAIL, params: { id: source.id } });
}

function onRowClick(_event: MouseEvent, payload: { item: TrustedSource }) {
	void openSource(payload.item);
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('settings.trustedSources.title'));
	await load();
});
</script>

<template>
	<N8nSettingsLayout full-width data-test-id="settings-trusted-sources">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.trustedSources.title')"
			:description="i18n.baseText('settings.trustedSources.description')"
			:show-docs-link="false"
		>
			<template #titleTrailing>
				<N8nPreviewBadge size="xsmall" />
			</template>
		</N8nSettingsPageHeader>

		<div v-if="canCreate && !apiUnavailable" :class="$style.toolbar">
			<N8nButton
				icon="plus"
				data-test-id="trusted-source-add"
				data-attr="trusted-source-add"
				@click="showCreateDialog = true"
			>
				{{ i18n.baseText('settings.trustedSources.create.title') }}
			</N8nButton>
		</div>

		<N8nCallout v-if="apiUnavailable" theme="warning" data-test-id="trusted-sources-unavailable">
			{{ i18n.baseText('settings.trustedSources.unavailable') }}
		</N8nCallout>

		<N8nDataTableServer
			v-else
			:headers="headers"
			:items="store.sources"
			:items-length="store.sources.length"
			:loading="store.isLoading"
			:pagination="false"
			:row-props="{ class: $style.row }"
			data-test-id="trusted-sources-table"
			@click:row="onRowClick"
		>
			<template v-if="showEmptyState" #cover>
				<div :class="$style.empty" data-test-id="trusted-sources-empty">
					<N8nHeading tag="h2" size="medium" bold>
						{{ i18n.baseText('settings.trustedSources.empty.title') }}
					</N8nHeading>
					<N8nText color="text-light">
						{{ i18n.baseText('settings.trustedSources.empty.description') }}
					</N8nText>
				</div>
			</template>

			<template #[`item.name`]="{ item }">
				<div :class="$style.name">
					<!-- A button, so that keyboard users can open the source too. -->
					<button
						type="button"
						:class="$style.open"
						data-test-id="trusted-source-name"
						@click.stop="openSource(item)"
					>
						<N8nText size="medium" color="text-dark">{{ item.name }}</N8nText>
					</button>
					<N8nBadge v-if="holdsSsoLogin(item)" variant="primary" data-test-id="trusted-source-sso">
						{{ i18n.baseText('settings.trustedSources.ssoLogin.badge') }}
					</N8nBadge>
				</div>
			</template>

			<template #[`item.type`]="{ item }">
				<N8nText size="small" color="text-base">
					{{
						item.type === 'saml'
							? i18n.baseText('settings.trustedSources.type.saml')
							: i18n.baseText('settings.trustedSources.type.oauth2')
					}}
				</N8nText>
			</template>

			<template #[`item.issuer`]="{ item }">
				<N8nText size="small" color="text-base" :class="$style.issuer">{{ item.issuer }}</N8nText>
			</template>

			<template #[`item.managedBy`]="{ item }">
				<N8nText size="small" color="text-base">
					{{
						item.managedBy === 'system'
							? i18n.baseText('settings.trustedSources.managedBy.system')
							: i18n.baseText('settings.trustedSources.managedBy.admin')
					}}
				</N8nText>
			</template>

			<template #[`item.status`]="{ item }">
				<TrustedSourceStatus :status="item.status" :last-error="item.lastError" />
			</template>

			<template #[`item.surfaces`]="{ item }">
				<div :class="$style.surfaces" data-test-id="trusted-source-surfaces">
					<N8nBadge v-for="id in enabledSurfaces(item)" :key="id" variant="outline">
						{{ surfaceLabel(id) }}
					</N8nBadge>
					<N8nText v-if="enabledSurfaces(item).length === 0" size="small" color="text-light">
						—
					</N8nText>
				</div>
			</template>
		</N8nDataTableServer>

		<TrustedSourceCreateDialog
			v-if="showCreateDialog"
			@close="showCreateDialog = false"
			@created="onCreated"
		/>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.toolbar {
	display: flex;
	justify-content: flex-end;
}

.row {
	cursor: pointer;
}

.name {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	padding-block: var(--spacing--2xs);
	min-width: 0;
}

.open {
	max-width: 100%;
	padding: 0;
	border: none;
	background: none;
	text-align: start;
	cursor: pointer;
}

.issuer {
	overflow-wrap: anywhere;
}

.surfaces {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}

.empty {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xl) var(--spacing--md);
	text-align: center;
}
</style>
