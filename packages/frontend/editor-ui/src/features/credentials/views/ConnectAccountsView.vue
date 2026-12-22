<script setup lang="ts">
import type { CredentialTypeAvailability, InstanceAiSetupItem } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nLogo,
	N8nSpinner,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import {
	ContactAdminModal,
	SCOPE_LABEL_KEY,
	useTypeAvailability,
} from '@n8n/frontend-module-type-availability-policies';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';
import { useRoute } from 'vue-router';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { getAppNameFromCredType, getAppNameFromNodeName } from '@/app/utils/nodeTypesUtils';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import CredentialTypeRestrictedMarker from '@/features/credentials/components/CredentialTypeRestrictedMarker.vue';
import { useContactAdminDialog } from '@/features/credentials/composables/useContactAdminDialog';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import { useWorkflowCredentialBinding } from '@/features/credentials/composables/useWorkflowCredentialBinding';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import QuickConnectButton from '@/features/credentials/quickConnect/components/QuickConnectButton.vue';
import { useWorkflowSetupItems } from '@/features/setupPanel/composables/useWorkflowSetupItems';

/**
 * The page that an MCP client opens when a workflow needs credentials. It lists each account,
 * lets the user connect it, and attaches the result to the nodes.
 */
type AccountItem = Extract<InstanceAiSetupItem, { kind: 'credential' }>;

const route = useRoute();
const i18n = useI18n();
const toast = useToast();
const documentTitle = useDocumentTitle();
const usersStore = useUsersStore();
const uiStore = useUIStore();
const credentialsStore = useCredentialsStore();
const nodeTypesStore = useNodeTypesStore();
const workflowsListStore = useWorkflowsListStore();
const oauth = useCredentialOAuth();
const { bindCredential } = useWorkflowCredentialBinding();

const workflowId = computed(() => String(route.params.workflowId));
const setup = useWorkflowSetupItems(workflowId);
const { credentialTypeRestriction } = useTypeAvailability(setup.workflowProjectId, workflowId);
const {
	isOpen: isContactAdminOpen,
	state: contactAdmin,
	request: requestContactAdmin,
} = useContactAdminDialog(() => {});

const busyMessageId = useId();
const workflowName = computed(
	() => workflowsListStore.getWorkflowById(workflowId.value)?.name ?? '',
);
const isLoading = ref(true);
const hasLoadError = ref(false);
const busyItemId = ref<string>();

// The link belongs to the user who started it. A second account in this browser must not
// connect its own credentials to the workflow.
const isWrongUser = computed(() => {
	const expected = route.query.user;
	return typeof expected === 'string' && expected !== usersStore.currentUserId;
});

function getAssignedCredentials(item: AccountItem) {
	return (item.nodeBindings ?? []).map(({ nodeName }) => ({
		nodeName,
		assigned: setup.getNodeByName(nodeName)?.credentials?.[item.credentialType],
	}));
}

/** A form saves its credential before the test, so a wrong key is also assigned to the nodes. */
function getFailedCredentialId(item: AccountItem) {
	return getAssignedCredentials(item)
		.map(({ assigned }) => assigned?.id)
		.find((id) => id && credentialsStore.credentialTestResults.get(id) === 'error');
}

const items = computed(() =>
	setup.derivedCredentialItems.value
		.filter((item): item is AccountItem => item.kind === 'credential')
		.map((item) => {
			const restriction = credentialTypeRestriction(item.credentialType);
			const hasFailed = getFailedCredentialId(item) !== undefined;
			return {
				item,
				name: getAppNameFromNodeName(
					getAppNameFromCredType(item.appDisplayName ?? item.credentialType),
				),
				nodes: (item.nodeBindings ?? []).map(({ nodeName }) => nodeName),
				restriction,
				// The workflow cannot use a restricted account, also when it is connected.
				isDone: !restriction && !hasFailed && setup.isItemDone(item),
				hasFailed,
				isOneClick: oauth.canOAuthCredentialQuickConnect(item.credentialType),
			};
		})
		.sort((a, b) => Number(a.restriction !== null) - Number(b.restriction !== null)),
);
const busyMessage = computed(() => {
	const busy = items.value.find(({ item }) => item.id === busyItemId.value);
	return busy
		? i18n.baseText('connectAccounts.busy', { interpolate: { account: busy.name } })
		: undefined;
});
const doneCount = computed(() => items.value.filter(({ isDone }) => isDone).length);
const isComplete = computed(() => doneCount.value === items.value.length);

function scopeLabel({ scope }: CredentialTypeAvailability) {
	return i18n.baseText(
		scope ? SCOPE_LABEL_KEY[scope] : 'typeAvailabilityPolicies.restrictedNodes.scope.generic',
	);
}

async function attach(item: AccountItem, credentialId: string) {
	try {
		const credential = credentialsStore.getCredentialById(credentialId);
		await bindCredential(
			workflowId.value,
			// A node that already has a working account keeps it.
			getAssignedCredentials(item)
				.filter(({ assigned }) => !setup.isCredentialConfigured(assigned))
				.map(({ nodeName }) => nodeName),
			{ id: credential.id, name: credential.name, type: item.credentialType },
		);
		await setup.refreshWorkflow({ force: true });
	} catch (error) {
		toast.showError(error, i18n.baseText('connectAccounts.error.attach'));
	}
}

async function connect(item: AccountItem) {
	const nodeName = item.nodeBindings?.[0]?.nodeName;
	const node = nodeName ? setup.getNodeByName(nodeName) : undefined;

	if (!oauth.canOAuthCredentialQuickConnect(item.credentialType)) {
		const failedCredentialId = getFailedCredentialId(item);
		if (failedCredentialId) {
			uiStore.openExistingCredential(failedCredentialId, {
				hideAskAssistant: true,
				workflowId: workflowId.value,
				contextNode: node,
			});
			return;
		}
		uiStore.openNewCredential(
			item.credentialType,
			false,
			false,
			setup.workflowProjectId.value,
			undefined,
			nodeName,
			node,
			{
				closeOnSave: true,
				hideAskAssistant: true,
				workflowId: workflowId.value,
				onCredentialCreated: async ({ id }) => await attach(item, id),
			},
		);
		return;
	}

	busyItemId.value = item.id;
	try {
		const credential = await oauth.createAndAuthorize(item.credentialType, node?.type, {
			projectId: setup.workflowProjectId.value,
			workflowId: workflowId.value,
			credentialFetchScope: { workflowId: workflowId.value, forAssistant: true },
		});
		if (credential) await attach(item, credential.id);
	} finally {
		busyItemId.value = undefined;
	}
}

async function load() {
	isLoading.value = true;
	hasLoadError.value = false;
	try {
		await Promise.all([
			credentialsStore.fetchCredentialTypes(false),
			nodeTypesStore.loadNodeTypesIfNotLoaded(),
			setup.refreshWorkflow({ force: true }),
			setup.refreshCredentials(),
		]);
		// `refreshWorkflow` does not reject, so the page checks the result.
		hasLoadError.value = !setup.isWorkflowAvailable.value || !setup.credentialsAvailable.value;
	} catch {
		hasLoadError.value = true;
	} finally {
		isLoading.value = false;
	}
}

onMounted(async () => {
	documentTitle.set(i18n.baseText('connectAccounts.title'));
	if (!isWrongUser.value) await load();
});
onBeforeUnmount(() => oauth.cancelAuthorize());
</script>

<template>
	<div :class="$style.overlay">
		<main :class="$style.card" data-test-id="connect-accounts-view">
			<N8nLogo size="small" collapsed release-channel="stable" />

			<N8nCallout v-if="isWrongUser" theme="warning" data-test-id="connect-accounts-wrong-user">
				{{
					i18n.baseText('connectAccounts.wrongUser', {
						interpolate: { email: usersStore.currentUser?.email ?? '' },
					})
				}}
			</N8nCallout>

			<N8nSpinner v-else-if="isLoading" />

			<N8nCallout v-else-if="hasLoadError" theme="danger" role="alert">
				{{ i18n.baseText('connectAccounts.error.load') }}
				<template #actions>
					<N8nButton variant="outline" size="small" @click="load">
						{{ i18n.baseText('generic.retry') }}
					</N8nButton>
				</template>
			</N8nCallout>

			<template v-else>
				<header :class="$style.header" aria-live="polite">
					<N8nText tag="h1" size="xlarge" bold>
						{{
							i18n.baseText(
								isComplete ? 'connectAccounts.complete.heading' : 'connectAccounts.heading',
							)
						}}
					</N8nText>
					<N8nText color="text-light">
						{{
							isComplete
								? i18n.baseText('connectAccounts.complete.description')
								: i18n.baseText('connectAccounts.description', {
										interpolate: { workflow: workflowName },
									})
						}}
					</N8nText>
				</header>

				<ul :class="$style.list">
					<li
						v-for="{ item, name, nodes, restriction, isDone, hasFailed, isOneClick } in items"
						:key="item.id"
						:class="$style.row"
						data-test-id="connect-accounts-item"
					>
						<CredentialIcon :credential-type-name="item.credentialType" :size="24" />
						<div :class="$style.details">
							<N8nText bold>{{ name }}</N8nText>
							<N8nText v-if="hasFailed" size="small" color="danger">
								{{ i18n.baseText('connectAccounts.failed') }}
							</N8nText>
							<N8nText v-else size="small" color="text-light">
								{{
									i18n.baseText('connectAccounts.usedBy', {
										interpolate: { nodes: nodes.join(', ') },
									})
								}}
							</N8nText>
						</div>
						<span v-if="restriction" :class="$style.restricted">
							<N8nText size="small" color="text-light">
								{{ scopeLabel(restriction) }}
							</N8nText>
							<CredentialTypeRestrictedMarker
								telemetry-source="connect_accounts"
								placement="field"
								:name="name"
								:restriction="restriction"
								@contact-admin="(audience) => requestContactAdmin(name, audience)"
							/>
						</span>
						<span v-else-if="isDone" :class="$style.connected">
							<N8nIcon icon="circle-check" size="small" />
							{{ i18n.baseText('connectAccounts.connected') }}
						</span>
						<QuickConnectButton
							v-else-if="isOneClick"
							:credential-type-name="item.credentialType"
							:service-name="name"
							:label="i18n.baseText('connectAccounts.connect')"
							:disabled="busyMessage !== undefined"
							:disabled-tooltip="busyMessage"
							:aria-describedby="busyMessage && busyMessageId"
							@click="connect(item)"
						/>
						<N8nTooltip v-else as-child :disabled="!busyMessage" :content="busyMessage">
							<N8nButton
								variant="outline"
								:disabled="busyMessage !== undefined"
								focusable-when-disabled
								:aria-describedby="busyMessage && busyMessageId"
								@click="connect(item)"
							>
								{{
									i18n.baseText(
										hasFailed ? 'connectAccounts.checkDetails' : 'connectAccounts.enterDetails',
									)
								}}
							</N8nButton>
						</N8nTooltip>
					</li>
				</ul>

				<N8nText v-if="busyMessage" :id="busyMessageId" size="small" role="status">
					{{ busyMessage }}
				</N8nText>

				<N8nText v-if="!isComplete" size="small" color="text-light">
					{{ i18n.baseText('connectAccounts.privacy') }}
				</N8nText>
			</template>
		</main>
		<ContactAdminModal
			v-model:open="isContactAdminOpen"
			telemetry-source="connect_accounts"
			kind="credential"
			:type-name="contactAdmin.subject"
			:audience="contactAdmin.audience"
		/>
	</div>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins';

.overlay {
	position: fixed;
	inset: 0;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	padding: var(--spacing--4xl) var(--spacing--sm);
	overflow-y: auto;
	scrollbar-gutter: stable;
	background: var(--background--subtle);
	@include mixins.scroll-bar;
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	max-width: 36rem;
	padding: var(--spacing--xl);
	background: var(--background--surface);
	background-clip: padding-box;
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--sm);
}

.header,
.details {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.details {
	flex: 1;
	min-width: 0;
}

.list {
	display: flex;
	flex-direction: column;
	list-style: none;
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	min-height: var(--spacing--3xl);
	padding: var(--spacing--sm) 0;
	border-top: var(--border);
}

.restricted {
	display: inline-flex;
	align-items: center;
}

.connected {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	color: var(--text-color--success);
	font-size: var(--font-size--sm);
}
</style>
