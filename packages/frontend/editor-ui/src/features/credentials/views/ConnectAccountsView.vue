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
import type { INodeCredentialsDetails } from 'n8n-workflow';
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRoute } from 'vue-router';

import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { HTTP_REQUEST_NODE_TYPE, HTTP_REQUEST_TOOL_NODE_TYPE } from '@/app/constants/nodeTypes';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { getAppNameFromCredType, getAppNameFromNodeName } from '@/app/utils/nodeTypesUtils';
import CredentialIcon from '@/features/credentials/components/CredentialIcon.vue';
import CredentialTypeRestrictedMarker from '@/features/credentials/components/CredentialTypeRestrictedMarker.vue';
import { useContactAdminDialog } from '@/features/credentials/composables/useContactAdminDialog';
import { useCredentialOAuth } from '@/features/credentials/composables/useCredentialOAuth';
import { useWorkflowCredentialBinding } from '@/features/credentials/composables/useWorkflowCredentialBinding';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import QuickConnectButton from '@/features/credentials/quickConnect/components/QuickConnectButton.vue';
import { useWorkflowSetupItems } from '@/features/setupPanel/composables/useWorkflowSetupItems';

/**
 * The page that an MCP client opens when a workflow needs credentials. It lists each account,
 * lets the user connect it, and attaches the result to the nodes.
 */
type AccountItem = Extract<InstanceAiSetupItem, { kind: 'credential' }>;

/**
 * `other`: the account exists, but this user cannot use it, so the page must not replace it.
 * `needed`: the node has no account, a deleted one, or one whose sign-in is not complete.
 */
type AssignedState = 'connected' | 'other' | 'needed';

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
let reopenSignIn: (() => void) | undefined;

// The link belongs to the user who started it. A second account in this browser must not
// connect its own credentials to the workflow.
const isWrongUser = computed(() => {
	const expected = route.query.user;
	return typeof expected === 'string' && expected !== usersStore.currentUserId;
});

const canConnect = computed(() => !isWrongUser.value && !isLoading.value && !hasLoadError.value);

function getAssignedState(assigned: INodeCredentialsDetails | undefined): AssignedState {
	if (setup.isCredentialConfigured(assigned)) return 'connected';
	if (!assigned?.id || setup.getUsableCredential(assigned.id)) return 'needed';
	// The server lists each credential of the workflow that still exists.
	const used = setup.usedCredentials.value.find(({ id }) => id === assigned.id);
	if (!used) return 'needed';
	return used.currentUserCanUse ? 'connected' : 'other';
}

/** The nodes of an account, without the nodes that can run without it. */
function getAssignedCredentials(item: AccountItem) {
	return (item.nodeBindings ?? []).flatMap(({ nodeName }) => {
		const node = setup.getNodeByName(nodeName);
		const isOptional = nodeTypesStore
			.getNodeType(node?.type ?? '', node?.typeVersion)
			?.credentials?.some(
				({ name, required }) => name === item.credentialType && required === false,
			);
		if (!node || isOptional) return [];
		const assigned = node.credentials?.[item.credentialType];
		return [
			{
				nodeName,
				node,
				assignedId: assigned?.id,
				assignedName: assigned?.name ?? '',
				state: getAssignedState(assigned),
			},
		];
	});
}

const hasFailedTest = (id: string | null | undefined) =>
	typeof id === 'string' && credentialsStore.credentialTestResults.get(id) === 'error';

/**
 * A form saves its credential before the test or the sign-in, so an account that does not work is
 * also assigned to the nodes. The user continues with that account, not with a second one.
 */
function getUnfinishedCredentialId(item: AccountItem) {
	return (
		getAssignedCredentials(item).find(
			({ assignedId, state }) =>
				hasFailedTest(assignedId) ||
				(state === 'needed' && assignedId && setup.getUsableCredential(assignedId)),
		)?.assignedId ?? undefined
	);
}

const items = computed(() =>
	setup.derivedCredentialItems.value
		.filter((item): item is AccountItem => item.kind === 'credential')
		.map((item) => ({ item, assignments: getAssignedCredentials(item) }))
		.filter(({ assignments }) => assignments.length > 0)
		.map(({ item, assignments }) => {
			const restriction = credentialTypeRestriction(item.credentialType);
			const hasFailed = assignments.some(({ assignedId }) => hasFailedTest(assignedId));
			const others = assignments.filter(({ state }) => state === 'other');
			const needed = assignments.filter(({ state }) => state === 'needed');
			const isAssigned = needed.length === 0;
			return {
				item,
				name: getAppNameFromNodeName(
					getAppNameFromCredType(item.appDisplayName ?? item.credentialType),
				),
				nodes: (isAssigned ? assignments : needed).map(({ nodeName }) => nodeName).join(', '),
				others,
				restriction,
				// The workflow cannot use a restricted account, also when it is connected.
				isDone: !restriction && !hasFailed && isAssigned,
				isManagedByOther: others.length === assignments.length,
				hasFailed,
				isOneClick: isOneClick(item),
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
const heading = computed(() => {
	if (!isComplete.value) return i18n.baseText('connectAccounts.heading');
	// The user cannot publish with an account that its owner did not share.
	return items.value.some(({ others }) => others.length > 0)
		? i18n.baseText('connectAccounts.complete.headingOwnOnly')
		: i18n.baseText('connectAccounts.complete.heading');
});

const signedInAs = computed(() => {
	const { fullName, email } = usersStore.currentUser ?? {};
	if (!email) return '';
	return fullName
		? i18n.baseText('oauth.consentView.signedInAs', { interpolate: { name: fullName, email } })
		: i18n.baseText('oauth.consentView.signedInAsEmail', { interpolate: { email } });
});
const instanceHost = window.location.host;

/** A one-click account blocks HTTP Request nodes, so there the user sets the domains in the form. */
function isOneClick(item: AccountItem) {
	return (
		oauth.canOAuthCredentialQuickConnect(item.credentialType) &&
		!getAssignedCredentials(item).some(({ node }) =>
			[HTTP_REQUEST_NODE_TYPE, HTTP_REQUEST_TOOL_NODE_TYPE].includes(node.type),
		)
	);
}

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
			// A node keeps an account that works, and an account of someone else.
			getAssignedCredentials(item).filter(({ state }) => state === 'needed'),
			{ id: credential.id, name: credential.name, type: item.credentialType },
		);
		await setup.refreshWorkflow({ force: true });
	} catch (error) {
		toast.showError(error, i18n.baseText('connectAccounts.error.attach'));
	}
}

async function connect(item: AccountItem) {
	if (busyItemId.value === item.id) {
		reopenSignIn?.();
		return;
	}

	const assignments = getAssignedCredentials(item);
	const { nodeName, node } = assignments.find(({ state }) => state === 'needed') ?? assignments[0];

	if (!isOneClick(item)) {
		const unfinishedCredentialId = getUnfinishedCredentialId(item);
		if (unfinishedCredentialId) {
			uiStore.openExistingCredential(unfinishedCredentialId, {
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
		const credential = await oauth.createAndAuthorize(item.credentialType, node.type, {
			projectId: setup.workflowProjectId.value,
			workflowId: workflowId.value,
			credentialFetchScope: { workflowId: workflowId.value, forAssistant: true },
			onAuthorizationStarted: (reopen) => {
				reopenSignIn = reopen;
			},
		});
		if (credential) await attach(item, credential.id);
	} finally {
		busyItemId.value = undefined;
		reopenSignIn = undefined;
	}
}

// The form attaches its account before the user signs in, so the page reads the result again.
watch(
	() => uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]?.open,
	async (isOpen, wasOpen) => {
		if (isOpen || !wasOpen) return;
		try {
			await Promise.all([setup.refreshWorkflow({ force: true }), setup.refreshCredentials()]);
		} catch (error) {
			toast.showError(error, i18n.baseText('connectAccounts.error.load'));
		}
	},
);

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
	<main :class="$style.overlay">
		<div :class="$style.column" data-test-id="connect-accounts-view">
			<N8nLogo size="large" release-channel="stable" />
			<div :class="$style.card">
				<div :class="$style.body">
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
								{{ heading }}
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
								v-for="{
									item,
									name,
									nodes,
									others,
									restriction,
									isDone,
									isManagedByOther,
									hasFailed,
									isOneClick: canSignIn,
								} in items"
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
												interpolate: { nodes },
											})
										}}
									</N8nText>
									<N8nText
										v-for="{ nodeName, assignedName } in others"
										:key="nodeName"
										size="small"
										color="text-light"
									>
										{{
											i18n.baseText('connectAccounts.otherAccount', {
												interpolate: { node: nodeName, credential: assignedName },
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
								<N8nText v-else-if="isDone && isManagedByOther" size="small" color="text-light">
									{{ i18n.baseText('connectAccounts.managedByOther') }}
								</N8nText>
								<span v-else-if="isDone" :class="$style.connected">
									<N8nIcon icon="circle-check" size="small" />
									{{ i18n.baseText('connectAccounts.connected') }}
								</span>
								<QuickConnectButton
									v-else-if="canSignIn"
									:credential-type-name="item.credentialType"
									:service-name="name"
									:label="i18n.baseText('connectAccounts.connect')"
									:disabled="busyMessage !== undefined && item.id !== busyItemId"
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

						<div v-if="busyMessage" :class="$style.busy">
							<N8nText :id="busyMessageId" size="small" role="status">
								{{ busyMessage }}
							</N8nText>
							<N8nButton variant="ghost" size="small" @click="oauth.cancelAuthorize()">
								{{ i18n.baseText('connectAccounts.cancelSignIn') }}
							</N8nButton>
						</div>
					</template>
				</div>
				<div v-if="canConnect" :class="$style.privacy">
					<N8nIcon icon="lock" size="medium" />
					<div :class="$style.header">
						<N8nText size="small" bold>
							{{ i18n.baseText('connectAccounts.privacy.title') }}
						</N8nText>
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('connectAccounts.privacy.description') }}
						</N8nText>
					</div>
				</div>
			</div>
			<div :class="$style.identity" data-test-id="connect-accounts-identity">
				<N8nText size="small" color="text-light">{{ signedInAs }}</N8nText>
				<N8nText size="small" color="text-light">{{ instanceHost }}</N8nText>
			</div>
		</div>
		<ContactAdminModal
			v-model:open="isContactAdminOpen"
			telemetry-source="connect_accounts"
			kind="credential"
			:type-name="contactAdmin.subject"
			:audience="contactAdmin.audience"
		/>
	</main>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/mixins';

.overlay {
	position: fixed;
	inset: 0;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	padding: var(--spacing--2xl) var(--spacing--sm);
	overflow-y: auto;
	scrollbar-gutter: stable;
	background: var(--background--subtle);
	@include mixins.scroll-bar;
}

.column {
	display: flex;
	flex-direction: column;
	align-items: center;
	width: 100%;
	max-width: 36rem;
	overflow-wrap: anywhere;
}

.card {
	width: 100%;
	overflow: hidden;
	background: var(--background--surface);
	background-clip: padding-box;
	border: var(--border);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--sm);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	padding: var(--spacing--xl);

	&:not(:last-child) {
		padding-bottom: var(--spacing--sm);
	}
}

.privacy {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm) var(--spacing--xl);
	color: var(--text-color--subtle);
	background: var(--background--subtle);
	border-top: var(--border);
}

.identity {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--md);
	text-align: center;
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

.busy {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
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
