<script setup lang="ts">
import type { InstanceAiSetupItem } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nCallout, N8nIcon, N8nLogo, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { getAppNameFromCredType, getAppNameFromNodeName } from '@/app/utils/nodeTypesUtils';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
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
const workflowsListStore = useWorkflowsListStore();
const oauth = useCredentialOAuth();
const { bindCredential } = useWorkflowCredentialBinding();

const workflowId = computed(() => String(route.params.workflowId));
const setup = useWorkflowSetupItems(workflowId);

const workflowName = ref('');
const isLoading = ref(true);
const hasLoadError = ref(false);
const busyItemId = ref<string>();

// The link belongs to the user who started it. A second account in this browser must not
// connect its own credentials to the workflow.
const isWrongUser = computed(() => {
	const expected = route.query.user;
	return typeof expected === 'string' && expected !== usersStore.currentUserId;
});

const items = computed(() =>
	setup.derivedCredentialItems.value
		.filter((item): item is AccountItem => item.kind === 'credential')
		.map((item) => ({
			item,
			name: getAppNameFromNodeName(
				getAppNameFromCredType(item.appDisplayName ?? item.credentialType),
			),
			nodes: (item.nodeBindings ?? []).map(({ nodeName }) => nodeName),
			isDone: setup.isItemDone(item),
			isOneClick: oauth.canOAuthCredentialQuickConnect(item.credentialType),
		})),
);
const isReady = computed(
	() => !isLoading.value && setup.isWorkflowAvailable.value && setup.credentialsAvailable.value,
);
const doneCount = computed(() => items.value.filter(({ isDone }) => isDone).length);
const isComplete = computed(() => isReady.value && doneCount.value === items.value.length);

async function attach(item: AccountItem, credentialId: string) {
	try {
		const credential = credentialsStore.getCredentialById(credentialId);
		await bindCredential(
			workflowId.value,
			(item.nodeBindings ?? []).map(({ nodeName }) => nodeName),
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

onMounted(async () => {
	documentTitle.set(i18n.baseText('connectAccounts.title'));
	if (isWrongUser.value) return;
	try {
		const [workflow] = await Promise.all([
			workflowsListStore.fetchWorkflow(workflowId.value),
			credentialsStore.fetchCredentialTypes(false),
			// The setup items read this list too, but do not report when it cannot load.
			credentialsStore.fetchUsableCredentials({ workflowId: workflowId.value, forAssistant: true }),
		]);
		workflowName.value = workflow.name;
	} catch {
		hasLoadError.value = true;
	} finally {
		isLoading.value = false;
	}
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

			<N8nCallout v-else-if="hasLoadError" theme="danger">
				{{ i18n.baseText('connectAccounts.error.load') }}
			</N8nCallout>

			<N8nSpinner v-else-if="!isReady" />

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
						v-for="{ item, name, nodes, isDone, isOneClick } in items"
						:key="item.id"
						:class="$style.row"
						data-test-id="connect-accounts-item"
					>
						<CredentialIcon :credential-type-name="item.credentialType" :size="24" />
						<div :class="$style.details">
							<N8nText bold>{{ name }}</N8nText>
							<N8nText size="small" color="text-light">
								{{
									i18n.baseText('connectAccounts.usedBy', {
										interpolate: { nodes: nodes.join(', ') },
									})
								}}
							</N8nText>
						</div>
						<span v-if="isDone" :class="$style.connected">
							<N8nIcon icon="circle-check" size="small" />
							{{ i18n.baseText('connectAccounts.connected') }}
						</span>
						<QuickConnectButton
							v-else-if="isOneClick"
							:credential-type-name="item.credentialType"
							:service-name="name"
							:label="i18n.baseText('connectAccounts.connect')"
							:disabled="busyItemId !== undefined"
							@click="connect(item)"
						/>
						<N8nButton
							v-else
							variant="outline"
							:disabled="busyItemId !== undefined"
							@click="connect(item)"
						>
							{{ i18n.baseText('connectAccounts.enterDetails') }}
						</N8nButton>
					</li>
				</ul>

				<N8nText v-if="!isComplete" size="small" color="text-light">
					{{ i18n.baseText('connectAccounts.privacy') }}
				</N8nText>
			</template>
		</main>
	</div>
</template>

<style lang="scss" module>
.overlay {
	position: fixed;
	inset: 0;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	padding: var(--spacing--4xl) var(--spacing--sm);
	overflow-y: auto;
	background: var(--background--subtle);
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	max-width: 36rem;
	padding: var(--spacing--xl);
	background: var(--background--surface);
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

.connected {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	color: var(--text-color--success);
	font-size: var(--font-size--sm);
}
</style>
