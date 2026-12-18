<script lang="ts" setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import dateformat from 'dateformat';
import {
	MAX_ACTIVE_SERVICE_ACCOUNT_CREDENTIALS,
	type ServiceAccountCredentialCreatedResponse,
	type ServiceAccountCredentialResponse,
	type ServiceAccountResponse,
} from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nAlertDialog,
	N8nBadge,
	N8nButton,
	N8nCallout,
	N8nCopyInput,
	N8nEmptyState,
	N8nIcon,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsSection,
	N8nTabs,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import {
	getServiceAccount,
	getServiceAccountCredentials,
	revokeServiceAccountCredential,
} from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { SERVICE_ACCOUNT_ROUTE_PARAM } from '@/features/settings/users/users.constants';
import { creatorName } from '@/features/settings/users/users.utils';
import {
	useServiceAccountActions,
	useServiceAccountMenu,
} from '@/features/settings/users/composables/useServiceAccountActions';
import type { ServiceAccountAction } from '@/features/settings/users/users.types';
import ClientSecretRevealDialog from '@/features/settings/users/components/ClientSecretRevealDialog.vue';
import ClientSecretsTable from '@/features/settings/users/components/ClientSecretsTable.vue';
import ServiceAccountIdentity from '@/features/settings/users/components/ServiceAccountIdentity.vue';
import GenerateClientSecretDialog from '@/features/settings/users/components/GenerateClientSecretDialog.vue';

const route = useRoute();
const router = useRouter();
const i18n = useI18n();
const rootStore = useRootStore();
const documentTitle = useDocumentTitle();
const { showToast, showError } = useToast();

const id = computed(() => String(route.params[SERVICE_ACCOUNT_ROUTE_PARAM]));
const account = ref<ServiceAccountResponse | null>(null);
const credentials = ref<ServiceAccountCredentialResponse[]>([]);
/** True once the credentials loaded. After a failed load, the empty state would be wrong. */
const credentialsLoaded = ref(false);
/** True after a failed load. The page offers a retry, and the admin can still generate a secret. */
const credentialsFailed = ref(false);
const generateOpen = ref(false);
const generated = ref<ServiceAccountCredentialCreatedResponse | null>(null);
/** True after the account failed to load. Without it, the page would stay empty. */
const accountFailed = ref(false);
const revoking = ref<ServiceAccountCredentialResponse | null>(null);
const revokeInProgress = ref(false);

const activeCount = computed(
	() => credentials.value.filter((credential) => credential.status === 'active').length,
);
const atLimit = computed(() => activeCount.value >= MAX_ACTIVE_SERVICE_ACCOUNT_CREDENTIALS);
/** The ID of the limit notice. The Generate button refers to it to tell why it is off. */
const LIMIT_NOTICE_ID = 'client-secrets-limit';
const limitText = computed(() =>
	i18n.baseText('settings.serviceAccounts.secrets.limit', {
		interpolate: { max: MAX_ACTIVE_SERVICE_ACCOUNT_CREDENTIALS },
	}),
);

const { menuItems } = useServiceAccountMenu();
const { request, confirm, cancel, confirmDialog } = useServiceAccountActions({
	onDone: async (change) => {
		// A deleted account has no page any more.
		if (change === 'delete') return goBack();
		await load();
	},
});

function onAction(action: ServiceAccountAction) {
	// The page has no "open" item: the user is on the page already.
	if (account.value && action !== 'open') void request(action, account.value);
}

type AccountTab = 'identity' | 'secrets';
/** The tab is in the URL, so a reload or a link opens the same tab. Identity is the default. */
const activeTab = computed<AccountTab>(() =>
	route.query.tab === 'secrets' ? 'secrets' : 'identity',
);
const tabOptions = computed(() => [
	{ value: 'identity' as const, label: i18n.baseText('settings.serviceAccounts.tabs.identity') },
	{ value: 'secrets' as const, label: i18n.baseText('settings.serviceAccounts.tabs.secrets') },
]);

function onTabChange(tab: AccountTab) {
	void router.replace({
		query: { ...route.query, tab: tab === 'secrets' ? 'secrets' : undefined },
	});
}

function onUpdated(updated: ServiceAccountResponse) {
	account.value = updated;
	documentTitle.set(updated.name);
}

/** "Created {date}, {time} by {name}", without the name when no user created the secret. */
function createdLine(credential: ServiceAccountCredentialResponse): string {
	const date = dateformat(credential.createdAt, 'd mmm yyyy, HH:MM');
	const name = creatorName(credential.createdBy);
	return name
		? i18n.baseText('settings.serviceAccounts.secrets.revokeDialog.createdBy', {
				interpolate: { date, name },
			})
		: i18n.baseText('settings.serviceAccounts.secrets.revokeDialog.created', {
				interpolate: { date },
			});
}

function goBack() {
	void router.push({ name: VIEWS.USERS_SETTINGS, query: { tab: 'service' } });
}

async function loadCredentials() {
	try {
		credentials.value = await getServiceAccountCredentials(rootStore.restApiContext, id.value);
		credentialsLoaded.value = true;
		credentialsFailed.value = false;
	} catch (error) {
		credentialsFailed.value = true;
		showError(error, i18n.baseText('settings.serviceAccounts.secrets.loadError'));
	}
}

async function load() {
	accountFailed.value = false;
	try {
		const [loaded] = await Promise.all([
			getServiceAccount(rootStore.restApiContext, id.value),
			loadCredentials(),
		]);
		account.value = loaded;
		documentTitle.set(loaded.name);
	} catch (error) {
		accountFailed.value = true;
		showError(error, i18n.baseText('settings.serviceAccounts.detail.loadError'));
	}
}

async function onGenerated(response: ServiceAccountCredentialCreatedResponse) {
	generated.value = response;
	await loadCredentials();
}

async function onRevoke() {
	if (!revoking.value) return;
	const credential = revoking.value;
	revokeInProgress.value = true;
	try {
		await revokeServiceAccountCredential(rootStore.restApiContext, id.value, credential.id);
		showToast({
			type: 'success',
			title: i18n.baseText('settings.serviceAccounts.secrets.revoked'),
			message: credential.name,
		});
		revoking.value = null;
		await loadCredentials();
	} catch (error) {
		showError(error, i18n.baseText('settings.serviceAccounts.secrets.revokeError'));
	} finally {
		revokeInProgress.value = false;
	}
}

onMounted(load);
</script>

<template>
	<!-- Full width for the table of secrets. The other parts stay in the centered column. -->
	<N8nSettingsLayout
		show-back
		full-width
		:back-label="i18n.baseText('settings.serviceAccounts.detail.back')"
		data-test-id="service-account-page"
		@back="goBack"
	>
		<N8nEmptyState
			v-if="accountFailed"
			:class="$style.column"
			:icon="{ type: 'icon', value: 'triangle-alert' }"
			:heading="i18n.baseText('settings.serviceAccounts.detail.loadError')"
			:description="i18n.baseText('settings.serviceAccounts.detail.loadError.description')"
			:button-text="i18n.baseText('settings.serviceAccounts.secrets.retry')"
			data-test-id="service-account-load-error"
			@click:button="load"
		/>
		<template v-else-if="account">
			<N8nSettingsPageHeader
				:title="account.name"
				:description="account.description ?? undefined"
				:show-docs-link="false"
			>
				<!-- The same placeholder as in the list, until accounts get their own icons. -->
				<template #leading>
					<span :class="$style.avatar" aria-hidden="true">
						<N8nIcon icon="key-round" size="large" color="text-base" />
					</span>
				</template>
				<template #actions>
					<N8nActionDropdown
						:items="menuItems(account)"
						:aria-label="
							i18n.baseText('settings.serviceAccounts.actions.label', {
								interpolate: { name: account.name },
							})
						"
						placement="bottom-end"
						data-test-id="service-account-page-actions"
						@select="onAction"
					/>
				</template>
				<template #titleTrailing>
					<N8nBadge v-if="account.disabled" variant="outline" size="small">
						{{ i18n.baseText('settings.serviceAccounts.status.disabled') }}
					</N8nBadge>
				</template>
			</N8nSettingsPageHeader>

			<div :class="$style.column">
				<N8nCallout
					v-if="account.disabled"
					theme="danger"
					data-test-id="service-account-disabled-notice"
				>
					{{ i18n.baseText('settings.serviceAccounts.detail.disabledNotice') }}
					<template #trailingContent>
						<N8nButton
							variant="ghost"
							size="small"
							:label="i18n.baseText('settings.serviceAccounts.actions.enable')"
							data-test-id="service-account-enable"
							@click="onAction('enable')"
						/>
					</template>
				</N8nCallout>

				<N8nTabs
					:model-value="activeTab"
					:options="tabOptions"
					data-test-id="service-account-tabs"
					@update:model-value="onTabChange"
				/>

				<!-- v-show keeps the tab mounted, so a save that ends after a tab change still updates
					the page. -->
				<ServiceAccountIdentity
					v-show="activeTab === 'identity'"
					:account="account"
					@updated="onUpdated"
				/>
			</div>

			<!-- No section title: the tab already names the section. -->
			<N8nSettingsSection v-if="activeTab === 'secrets'">
				<div :class="$style.toolbar">
					<!-- The client ID is next to the secrets, because an integration needs both. -->
					<div v-if="account.clientId" :class="$style.clientId">
						<N8nText color="text-dark">{{
							i18n.baseText('settings.serviceAccounts.secrets.clientId')
						}}</N8nText>
						<N8nCopyInput
							:value="account.clientId"
							:label="i18n.baseText('settings.serviceAccounts.secrets.clientId')"
							:copy-label="i18n.baseText('settings.serviceAccounts.createDialog.copy')"
							:copied-label="i18n.baseText('settings.serviceAccounts.createDialog.copied')"
							:class="$style.clientIdInput"
							data-test-id="client-secrets-client-id"
						/>
					</div>
					<div :class="$style.counter">
						<N8nText step="xs" color="text-base" role="status" data-test-id="client-secrets-count">
							{{
								i18n.baseText('settings.serviceAccounts.secrets.activeCount', {
									interpolate: {
										count: activeCount,
										max: MAX_ACTIVE_SERVICE_ACCOUNT_CREDENTIALS,
									},
								})
							}}
						</N8nText>
						<!-- At the limit, the button stays focusable, and its tooltip and the notice tell why
							it is off. -->
						<N8nTooltip
							v-if="credentials.length || credentialsFailed"
							as-child
							:disabled="!atLimit"
							:content="limitText"
						>
							<N8nButton
								:label="i18n.baseText('settings.serviceAccounts.secrets.generate')"
								:disabled="atLimit"
								focusable-when-disabled
								:aria-describedby="atLimit && !credentialsFailed ? LIMIT_NOTICE_ID : undefined"
								data-test-id="generate-client-secret-button"
								@click="generateOpen = true"
							/>
						</N8nTooltip>
					</div>
				</div>

				<N8nCallout
					v-if="credentialsFailed"
					theme="danger"
					data-test-id="client-secrets-load-error"
				>
					{{ i18n.baseText('settings.serviceAccounts.secrets.loadError') }}
					<template #trailingContent>
						<N8nButton
							variant="ghost"
							size="small"
							:label="i18n.baseText('settings.serviceAccounts.secrets.retry')"
							data-test-id="client-secrets-retry"
							@click="loadCredentials"
						/>
					</template>
				</N8nCallout>
				<template v-else-if="credentials.length">
					<N8nCallout
						v-if="atLimit"
						:id="LIMIT_NOTICE_ID"
						theme="warning"
						data-test-id="client-secrets-limit"
					>
						{{ limitText }}
					</N8nCallout>
					<ClientSecretsTable :credentials="credentials" @revoke="revoking = $event" />
					<N8nText step="xs" color="text-base">
						{{
							activeCount
								? i18n.baseText('settings.serviceAccounts.secrets.rotateHint')
								: i18n.baseText('settings.serviceAccounts.secrets.noActive')
						}}
					</N8nText>
				</template>
				<N8nEmptyState
					v-else-if="credentialsLoaded"
					:icon="{ type: 'icon', value: 'key-round' }"
					:heading="i18n.baseText('settings.serviceAccounts.secrets.empty.title')"
					:description="i18n.baseText('settings.serviceAccounts.secrets.empty.description')"
					:button-text="i18n.baseText('settings.serviceAccounts.secrets.generate')"
					data-test-id="client-secrets-empty-state"
					@click:button="generateOpen = true"
				/>
			</N8nSettingsSection>

			<GenerateClientSecretDialog
				v-model:open="generateOpen"
				:service-account-id="account.id"
				:disabled="account.disabled"
				@generated="onGenerated"
			/>
			<ClientSecretRevealDialog
				:generated="generated"
				:account-name="account.name"
				@close="generated = null"
			/>
			<N8nAlertDialog
				v-bind="confirmDialog"
				action-variant="destructive"
				:cancel-label="i18n.baseText('settings.serviceAccounts.actions.cancel')"
				size="medium"
				data-test-id="service-account-confirm-dialog"
				@update:open="(open: boolean) => !open && cancel()"
				@cancel="cancel"
				@action="confirm"
			/>
			<N8nAlertDialog
				:open="revoking !== null"
				:title="i18n.baseText('settings.serviceAccounts.secrets.revokeDialog.title')"
				:description="i18n.baseText('settings.serviceAccounts.secrets.revokeDialog.description')"
				:action-label="i18n.baseText('settings.serviceAccounts.secrets.revokeDialog.action')"
				action-variant="destructive"
				:cancel-label="i18n.baseText('settings.serviceAccounts.actions.cancel')"
				:loading="revokeInProgress"
				size="medium"
				data-test-id="revoke-client-secret-dialog"
				@update:open="(open: boolean) => !open && !revokeInProgress && (revoking = null)"
				@cancel="!revokeInProgress && (revoking = null)"
				@action="onRevoke"
			>
				<!-- Names the secret, so that the admin revokes the right one. -->
				<div
					v-if="revoking"
					:class="$style.revokeDetails"
					data-test-id="revoke-client-secret-details"
				>
					<N8nText bold color="text-dark">{{ revoking.name }}</N8nText>
					<N8nText step="xs" color="text-base">{{ createdLine(revoking) }}</N8nText>
				</div>
			</N8nAlertDialog>
		</template>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.avatar {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--2xl);
	height: var(--spacing--2xl);
	border: var(--border);
	border-radius: 50%;
}

.toolbar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	margin-bottom: var(--spacing--sm);
}

.clientId {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.clientIdInput {
	width: 360px;
}

.revokeDetails {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.column {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	/* The width of the page header, so that the notice, the tabs and Identity line up with it. */
	max-width: var(--settings-content--max-width, 45rem);
	margin-inline: auto;
}

.counter {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	/* Stays on the right, also without a client ID. */
	margin-inline-start: auto;
}
</style>
