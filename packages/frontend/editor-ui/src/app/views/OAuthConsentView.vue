<script setup lang="ts">
import {
	MCP_GATEWAY_TOKEN_SCOPE,
	MCP_SERVER_CONSENT_TYPE,
	mcpServerConnectRefusalSchema,
} from '@n8n/api-types';
import { useConsentStore } from '@/app/stores/consent.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { useI18n } from '@n8n/i18n';
import type { BaseTextKey } from '@n8n/i18n';
import { onMounted, onUnmounted, computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import type { ConsentDetailsPicker } from '@n8n/rest-api-client/api/consent';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nHeading,
	N8nIcon,
	N8nLogo,
	N8nNotice,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { MCP_SCOPE_GROUPS } from '@n8n/frontend-module-mcp';
import { useToast } from '@n8n/composables/useToast';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { ScopesSelector } from '@n8n/frontend-module-api-keys';

const consentStore = useConsentStore();
const usersStore = useUsersStore();

const route = useRoute();
// Id of the authorization request this screen was opened for, put in the URL by
// the /authorize redirect. Without it the server has no session to show.
const flowId = computed(() => (typeof route.query.flow === 'string' ? route.query.flow : ''));
// The flow the details on screen belong to. Decisions name this one, not the
// current URL, so the request the user approves is the request they were shown.
const shownFlowId = ref('');

const i18n = useI18n();
const documentTitle = useDocumentTitle();
const toast = useToast();
const telemetry = useTelemetry();

// Success state:
const waitingForRedirect = ref(false);
// Set instead of `waitingForRedirect` when the server silently reused a prior consent:
// the visitor never clicked anything here, so a "success" message would be confusing —
// this renders the same blank state as the initial fetch, not a message that then flashes.
const autoApprovedRedirect = ref(false);
const detailsResolved = ref(false);
const redirectUriTrusted = ref(false);
const selectedScopes = ref<string[]>([]);

let isActive = true;
onUnmounted(() => {
	isActive = false;
});

const error = computed(() => consentStore.error);
const loading = computed(() => consentStore.isLoading);

const errorMessage = computed(() => {
	if (consentStore.errorCode === 'resource_unavailable') {
		return i18n.baseText('oauth.consentView.error.resourceUnavailable');
	} else if (consentStore.errorCode === 'forbidden') {
		return i18n.baseText('oauth.consentView.error.insufficientScope');
	}
	return consentStore.error;
});

// Narrows away the auto-approved redirect signal, which carries none of these fields
// and is handled separately in `onMounted` before this is ever read.
const clientDetails = computed<ConsentDetailsPicker | null>(() => {
	const details = consentStore.consentDetails;
	return details && !details.autoApproved ? details : null;
});
const resourceName = computed(() => clientDetails.value?.resourceName);
const uiHints = computed(
	() => consentStore.consentDetails?.uiHints ?? consentStore.refusal?.uiHints,
);
const isMcpServerConsent = computed(() => uiHints.value?.consentType === MCP_SERVER_CONSENT_TYPE);
// A custom MCP server says why it refused, so the screen names the reason and the project.
const serverRefusal = computed(() => {
	const refusal = consentStore.refusal;
	if (consentStore.errorCode !== 'forbidden' || !refusal) return null;
	if (refusal.uiHints?.consentType !== MCP_SERVER_CONSENT_TYPE) return null;
	const reason = mcpServerConnectRefusalSchema.safeParse(refusal.reason);
	if (!reason.success) return null;
	const interpolate = {
		resourceName: refusal.resourceName ?? '',
		projectName: refusal.projectName ?? '',
	};
	return {
		heading: i18n.baseText(`oauth.consentView.mcpServer.refusal.${reason.data}.heading`, {
			interpolate,
		}),
		// A server in a personal project has no project name on this screen.
		description: refusal.projectName
			? i18n.baseText(`oauth.consentView.mcpServer.refusal.${reason.data}.description`, {
					interpolate,
				})
			: i18n.baseText(`oauth.consentView.mcpServer.refusal.${reason.data}.description.personal`),
	};
});
const allowLabel = computed(() => {
	if (isAppConsent.value) return i18n.baseText('oauth.consentView.app.allow');
	if (isMcpServerConsent.value) return i18n.baseText('generic.allow');
	return i18n.baseText('oauth.consentView.allow');
});
const signedInAs = computed(() => {
	const user = usersStore.currentUser;
	if (!user?.email) return null;
	return user.fullName
		? i18n.baseText('oauth.consentView.signedInAs', {
				interpolate: { name: user.fullName, email: user.email },
			})
		: i18n.baseText('oauth.consentView.signedInAsEmail', { interpolate: { email: user.email } });
});
const isAppConsent = computed(
	() => clientDetails.value?.isFirstParty && uiHints.value?.consentType === 'app',
);
// Localized noun for first-party copy, driven by the resource's consentType hint.
const firstPartyResourceType = computed(() =>
	i18n.baseText(
		`oauth.consentView.firstParty.type.${clientDetails.value?.uiHints?.consentType ?? 'default'}` as BaseTextKey,
	),
);
const availableScopes = computed(() => clientDetails.value?.scopes ?? []);
const hasScopes = computed(() => availableScopes.value.length > 0);
const trustRequired = computed(
	() => !!clientDetails.value?.redirectUri && !clientDetails.value?.isFirstParty,
);
// Apps outside n8n spend Gateway credits with this scope, so the screen warns while it is ticked.
// The daily limit comes from the MCP module settings, which every signed-in user loads.
const settingsStore = useSettingsStore();
const gatewayCreditsWarning = computed(() => {
	if (!selectedScopes.value.includes(MCP_GATEWAY_TOKEN_SCOPE)) return null;
	const clientName = clientDetails.value?.clientName ?? '';
	const limit = settingsStore.moduleSettings.mcp?.gatewayCreditsDailyLimitUsd;
	return limit === undefined
		? i18n.baseText('oauth.consentView.gatewayCredits.warning.noLimit', {
				interpolate: { clientName },
			})
		: i18n.baseText('oauth.consentView.gatewayCredits.warning', {
				interpolate: { clientName, limit: String(limit) },
			});
});
const noScopesSelected = computed(() => hasScopes.value && selectedScopes.value.length === 0);
const allowDisabled = computed(
	() =>
		loading.value ||
		error.value !== null ||
		!clientDetails.value ||
		(trustRequired.value && !redirectUriTrusted.value) ||
		noScopesSelected.value,
);
// Why Allow is disabled, surfaced as a tooltip on the button.
const allowDisabledReason = computed(() => {
	if (noScopesSelected.value) {
		return i18n.baseText('oauth.consentView.allowDisabled.noScopes');
	}
	if (trustRequired.value && !redirectUriTrusted.value) {
		return i18n.baseText('oauth.consentView.allowDisabled.trust');
	}
	return null;
});

watch(
	() => clientDetails.value?.redirectUri,
	() => {
		redirectUriTrusted.value = false;
	},
);

// The module settings load once at sign-in. Reload them when the screen offers Gateway credits,
// so the warning shows the daily limit that applies now. On a failure, the loaded limit stays.
watch(
	() => availableScopes.value.includes(MCP_GATEWAY_TOKEN_SCOPE),
	(offered) => {
		if (offered) void settingsStore.getModuleSettings().catch(() => {});
	},
	{ immediate: true },
);

// Preselect the user's previous grant for this client so re-consent respects
// their earlier decision; first-time consents default to everything grantable.
watch(
	availableScopes,
	(scopes) => {
		const previous = clientDetails.value?.previousScopes ?? [];
		selectedScopes.value = previous.length > 0 ? previous : [...scopes];
	},
	{ immediate: true },
);

const handleAllow = async () => {
	try {
		const response = await consentStore.approveConsent(
			shownFlowId.value,
			true,
			hasScopes.value ? selectedScopes.value : undefined,
		);
		telemetry.track('User approved MCP consent', {
			client_name: clientDetails.value?.clientName,
			selected_scopes: selectedScopes.value,
			selected_scopes_count: selectedScopes.value.length,
			all_scopes_selected: selectedScopes.value.length === availableScopes.value.length,
		});
		waitingForRedirect.value = true;
		window.location.href = response.redirectUrl;
	} catch (err) {
		toast.showError(err, i18n.baseText('oauth.consentView.error.allow'));
	}
};

const handleDeny = async () => {
	try {
		await consentStore.approveConsent(shownFlowId.value, false);
		telemetry.track('User denied MCP consent', {
			client_name: clientDetails.value?.clientName,
		});
		window.location.href = window.BASE_PATH ?? '/';
	} catch (err) {
		toast.showError(err, i18n.baseText('oauth.consentView.error.deny'));
	}
};

// On a failed details fetch the session is already gone (the server clears it,
// e.g. on resource_unavailable), so there's nothing to approve/deny — just leave.
const handleClose = () => {
	window.location.href = window.BASE_PATH ?? '/';
};

const loadDetails = async (flow: string) => {
	try {
		const details = await consentStore.fetchConsentDetails(flow);
		if (!isActive || flow !== flowId.value) return;
		shownFlowId.value = flow;
		detailsResolved.value = true;
		if (details?.autoApproved && details.redirectUrl) {
			autoApprovedRedirect.value = true;
			window.location.href = details.redirectUrl;
			return;
		}
		telemetry.track('User viewed MCP consent screen', {
			client_name: clientDetails.value?.clientName,
			available_scopes_count: availableScopes.value.length,
		});
	} catch (err) {
		if (!isActive || flow !== flowId.value) return;
		shownFlowId.value = flow;
		// The refusal screen already says why, so a toast would repeat it.
		if (serverRefusal.value) return;
		toast.showError(err, i18n.baseText('oauth.consentView.error.fetchDetails'));
	}
};

onMounted(() => {
	documentTitle.set(i18n.baseText('oauth.consentView.title'));
});

// A second /authorize can land on this route with a different flow while the
// component stays mounted, which would leave one request on screen and another
// under the buttons. Reload whenever the id changes.
watch(
	flowId,
	async (flow) => {
		detailsResolved.value = false;
		shownFlowId.value = '';
		await loadDetails(flow);
	},
	{ immediate: true },
);
</script>

<template>
	<div :class="$style.overlay">
		<div :class="$style['consent-dialog']">
			<header :class="$style.header">
				<div :class="$style.logo">
					<N8nIcon
						v-if="uiHints?.icon"
						:icon="uiHints.icon"
						size="large"
						color="text-dark"
						data-test-id="consent-client-icon"
					/>
					<N8nIcon
						v-else-if="detailsResolved || error"
						icon="mcp"
						size="large"
						color="text-dark"
						data-test-id="consent-client-icon"
					/>
				</div>
				<!-- Pending-connection connector: a dashed SVG line marching toward the n8n tile
				     with a slow muted spinner badge. Decorative. It stops on an error, because
				     no connection is pending then. -->
				<span
					:class="[$style.connector, { [$style.stopped]: error }]"
					aria-hidden="true"
					data-test-id="consent-connector"
				>
					<svg viewBox="0 0 64 8" preserveAspectRatio="none">
						<line
							:class="$style['connector-line']"
							x1="0"
							y1="4"
							x2="64"
							y2="4"
							stroke="currentColor"
							stroke-width="1.5"
							stroke-linecap="round"
							stroke-dasharray="2 5"
						/>
					</svg>
					<span v-if="!error" :class="$style.badge" data-test-id="consent-connector-spinner">
						<N8nIcon :class="$style['badge-spinner']" icon="loader-circle" size="large" />
					</span>
				</span>
				<div :class="$style.logo">
					<N8nLogo size="small" :collapsed="true" release-channel="stable" />
				</div>
			</header>
			<!-- Success screen, show while waiting to be redirected back to client -->
			<div v-if="waitingForRedirect" :class="$style.success" data-test-id="consent-success-screen">
				<N8nHeading tag="h2" size="large" :bold="true">
					{{ i18n.baseText('oauth.consentView.success.title') }}
				</N8nHeading>
				<N8nText color="text-base">
					{{ i18n.baseText('oauth.consentView.success.description') }}
				</N8nText>
			</div>
			<!-- Rejection state: the details fetch failed (e.g. the requested resource
				is no longer available), so we must not present a consent grant. -->
			<div v-else-if="serverRefusal" :class="$style.content" data-test-id="consent-refusal">
				<N8nHeading tag="h2" size="large" :bold="true">
					{{ serverRefusal.heading }}
				</N8nHeading>
				<N8nText color="text-base" size="medium">{{ serverRefusal.description }}</N8nText>
				<N8nText
					v-if="signedInAs"
					color="text-light"
					size="small"
					data-test-id="consent-signed-in-as"
				>
					{{ signedInAs }}
				</N8nText>
			</div>
			<div v-else-if="error" :class="$style.content" data-test-id="consent-error">
				<N8nHeading tag="h2" size="large" :bold="true">
					{{ i18n.baseText('oauth.consentView.error.heading') }}
				</N8nHeading>
				<N8nNotice
					theme="danger"
					:data-test-id="'consent-error-notice'"
					:content="errorMessage ?? ''"
				></N8nNotice>
			</div>
			<!-- Nothing resolved yet, or the server just silently reused a prior consent:
				never guess at generic instance-wide copy, and never announce a "success"
				the visitor didn't ask for — the header's own connector spinner already
				signals activity while this redirects. -->
			<div
				v-else-if="autoApprovedRedirect || !detailsResolved"
				:class="$style.content"
				data-test-id="consent-loading"
			/>
			<!-- Default content -->
			<div v-else :class="$style.content" data-test-id="consent-content">
				<N8nHeading v-if="isMcpServerConsent" tag="h2" size="large" :bold="true">
					{{
						i18n.baseText('oauth.consentView.mcpServer.heading', {
							interpolate: {
								clientName: clientDetails?.clientName ?? '',
								resourceName: resourceName ?? '',
							},
						})
					}}
				</N8nHeading>
				<N8nHeading v-else-if="clientDetails?.isFirstParty" tag="h2" size="large" :bold="true">
					{{
						i18n.baseText(
							isAppConsent
								? 'oauth.consentView.app.heading'
								: 'oauth.consentView.firstParty.heading',
							{ interpolate: { resourceName: resourceName ?? '' } },
						)
					}}
				</N8nHeading>
				<!-- A resource that advertises scopes is not a workflow; the scope list says what it grants. -->
				<N8nHeading v-else-if="resourceName && hasScopes" tag="h2" size="large" :bold="true">
					{{
						i18n.baseText('oauth.consentView.headingWithResource', {
							interpolate: { clientName: clientDetails?.clientName ?? '', resourceName },
						})
					}}
				</N8nHeading>
				<N8nHeading v-else-if="resourceName" tag="h2" size="large" :bold="true">
					{{
						i18n.baseText('oauth.consentView.headingWithWorkflow', {
							interpolate: { clientName: clientDetails?.clientName ?? '', resourceName },
						})
					}}
				</N8nHeading>
				<N8nHeading v-else tag="h2" size="large" :bold="true">
					{{
						i18n.baseText('oauth.consentView.heading', {
							interpolate: { clientName: clientDetails?.clientName ?? '' },
						})
					}}
				</N8nHeading>
				<div :class="$style['text-content']">
					<template v-if="isMcpServerConsent">
						<N8nText color="text-base" size="medium">
							{{
								i18n.baseText('oauth.consentView.mcpServer.description', {
									interpolate: { clientName: clientDetails?.clientName ?? '' },
								})
							}}
						</N8nText>
						<N8nText
							v-if="signedInAs"
							color="text-light"
							size="small"
							data-test-id="consent-signed-in-as"
						>
							{{ signedInAs }}
						</N8nText>
					</template>
					<N8nText v-else-if="clientDetails?.isFirstParty" color="text-base" size="medium">
						{{
							isAppConsent
								? i18n.baseText('oauth.consentView.app.description')
								: i18n.baseText('oauth.consentView.firstParty.description', {
										interpolate: { resourceType: firstPartyResourceType },
									})
						}}
					</N8nText>
					<N8nText v-else-if="hasScopes" color="text-base" size="medium">
						{{
							i18n.baseText('oauth.consentView.scopes.description', {
								interpolate: { clientName: clientDetails?.clientName ?? '' },
							})
						}}
					</N8nText>
					<N8nText v-else-if="resourceName" color="text-base" size="medium">
						{{
							i18n.baseText('oauth.consentView.descriptionWithWorkflow', {
								interpolate: { clientName: clientDetails?.clientName ?? '' },
							})
						}}
					</N8nText>
					<N8nText v-else color="text-base" size="medium">
						{{
							i18n.baseText('oauth.consentView.description', {
								interpolate: { clientName: clientDetails?.clientName ?? '' },
							})
						}}
					</N8nText>
					<ScopesSelector
						v-if="hasScopes"
						v-model="selectedScopes"
						:available-scopes="availableScopes"
						:groups="MCP_SCOPE_GROUPS"
						:scope-tools="clientDetails?.scopeTools"
						i18n-key-prefix="oauth.consentView.scopes"
						root-test-id="consent-scopes"
					/>
					<ul v-else-if="!resourceName" :class="$style['permission-list']">
						<li>{{ i18n.baseText('oauth.consentView.action.listWorkflows') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.workflowDetails') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.executeWorkflows') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.executionDetails') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.createUpdateWorkflows') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.createDataTables') }}</li>
						<li>{{ i18n.baseText('oauth.consentView.action.searchProjectsAndFolders') }}</li>
					</ul>
					<N8nCallout
						v-if="hasScopes && gatewayCreditsWarning"
						theme="warning"
						data-test-id="consent-gateway-credits-warning"
					>
						{{ gatewayCreditsWarning }}
					</N8nCallout>
				</div>
			</div>
			<footer
				v-if="!waitingForRedirect && !autoApprovedRedirect && (error || detailsResolved)"
				:class="$style.footer"
			>
				<!-- Third-party clients: the redirect destination, with the trust acknowledgment
				     below it in the action row so it reads as a step rather than banner small
				     print. Both are gated on the same `trustRequired` as the Allow button, so the
				     screen can never ask for a confirmation it doesn't show. First-party clients
				     skip both — their redirect URI is the form itself. -->
				<div v-if="!error && trustRequired" :class="$style.divided">
					<N8nCallout
						theme="secondary"
						:iconless="true"
						:class="$style['redirect-note']"
						data-test-id="consent-redirect-warning"
					>
						<span :class="$style['redirect-note-title']">
							{{ i18n.baseText('oauth.consentView.redirectWarning.title') }}
						</span>
						<code :class="$style['redirect-url']" data-test-id="consent-redirect-uri">
							{{ clientDetails?.redirectUri }}
						</code>
					</N8nCallout>
				</div>
				<div :class="[$style['footer-actions'], $style.divided]">
					<N8nCheckbox
						v-if="!error && trustRequired"
						v-model="redirectUriTrusted"
						:class="$style['trust-confirm']"
						:label="i18n.baseText('oauth.consentView.redirectWarning.confirm')"
						data-test-id="consent-redirect-confirm"
					/>
					<div :class="$style['button-group']">
						<N8nButton
							v-if="error"
							variant="solid"
							:data-test-id="'consent-close-button'"
							:size="'large'"
							@click="handleClose"
						>
							{{
								serverRefusal
									? i18n.baseText('oauth.consentView.mcpServer.goToN8n')
									: i18n.baseText('generic.close')
							}}
						</N8nButton>
						<template v-else>
							<N8nButton
								variant="outline"
								:data-test-id="'consent-deny-button'"
								:size="'large'"
								:loading="loading"
								:disabled="loading"
								@click="handleDeny"
							>
								{{ i18n.baseText(isMcpServerConsent ? 'generic.cancel' : 'generic.deny') }}
							</N8nButton>
							<N8nTooltip as-child :disabled="!allowDisabled || !allowDisabledReason">
								<template #content>{{ allowDisabledReason }}</template>
								<N8nButton
									variant="solid"
									:data-test-id="'consent-allow-button'"
									:size="'large'"
									:loading="loading"
									:disabled="allowDisabled"
									:focusable-when-disabled="!!allowDisabledReason"
									@click="handleAllow"
								>
									{{ allowLabel }}
								</N8nButton>
							</N8nTooltip>
						</template>
					</div>
				</div>
			</footer>
		</div>
	</div>
</template>

<style module lang="scss">
.overlay {
	position: fixed;
	inset: 0;
	display: flex;
	justify-content: center;
	/* Top-aligned so a tall consent card scrolls within the page instead of clipping. */
	align-items: flex-start;
	padding: var(--spacing--xl) var(--spacing--sm);
	overflow-y: auto;
	background: var(--background--subtle);
	z-index: 1000;
}

.consent-dialog {
	position: relative;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	width: 100%;
	max-width: 36rem;
	/* Settle the card a step below the top on tall windows, but don't waste
	   vertical space in the short popup windows OAuth clients open. */
	margin-block-start: clamp(0px, calc(10vh - var(--spacing--3xl)), var(--spacing--4xl));
	padding: var(--spacing--xl);
	background: var(--background--surface);
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--sm);
}

.header {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--xs);
}

.logo {
	display: flex;
	justify-content: center;
	align-items: center;
	flex: 0 0 auto;
	width: calc(var(--spacing--md) * 2);
	height: calc(var(--spacing--md) * 2);
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: var(--radius--xs);
	background: var(--background--surface);
	box-shadow: var(--shadow--xs);
	color: var(--text-color--subtle);
}

.connector {
	position: relative;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--3xl);
	height: var(--spacing--2xs);
	color: var(--color--primary);

	svg {
		display: block;
		width: 100%;
		height: 100%;
		overflow: visible;
	}
}

/* Dashes march toward the n8n tile (right); a whole dash period (2 + 5) keeps the loop seamless. */
.connector-line {
	animation: mcp-connector-dash 0.8s linear infinite;
}

@keyframes mcp-connector-dash {
	to {
		stroke-dashoffset: -14;
	}
}

/* Muted spinner disc centered over the connector; the surface fill lets it overlap the line. */
.badge {
	position: absolute;
	top: 50%;
	left: 50%;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	transform: translate(-50%, -50%);
	width: var(--spacing--lg);
	height: var(--spacing--lg);
	border-radius: var(--radius--full);
	background: var(--background--surface);
	color: var(--color--text--tint-1);
	line-height: 0;
}

/* Slow, calm rotation since the spinner can sit on screen while the user decides. */
.badge-spinner {
	transform-origin: center;
	animation: mcp-connector-spin 2s linear infinite;
}

@keyframes mcp-connector-spin {
	to {
		transform: rotate(360deg);
	}
}

.stopped .connector-line {
	animation: none;
}

@media (prefers-reduced-motion: reduce) {
	.connector-line,
	.badge-spinner {
		animation: none;
	}
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.success {
	padding: var(--spacing--xl);
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--2xs);
	text-align: center;
}

.text-content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.permission-list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-left: var(--spacing--lg);
	list-style-type: disc;

	li {
		color: var(--color--text);
		font-size: var(--font-size--2xs);
	}
}

/* The gap gives each separator the same breathing room above the line as the
   `.divided` padding gives below it. */
.footer {
	width: 100%;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

/* Hairline separators keep the redirect note and the action row as distinct steps
   without adding more nested boxes. */
.divided {
	padding-block-start: var(--spacing--sm);
	border-block-start: var(--border-width, 1px) solid var(--border-color--subtle);
}

/* The `secondary` callout theme is purple; retint it to a neutral grey so the note
   reads as information rather than as a banner users learn to skip. Retinting the
   theme's own custom properties rather than the resolved colors keeps this working
   regardless of whether the callout's CSS is bundled before or after this file. */
.redirect-note {
	--callout--border-color--secondary: var(--border-color--subtle);
	--callout--color--background--secondary: var(--background--subtle);
	--callout--color--text--secondary: var(--text-color--subtle);
}

/* Both lines size themselves rather than restyling the callout's inner N8nText,
   which is an implementation detail of the component. */
.redirect-note-title,
.redirect-url {
	display: block;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--lg);
}

.redirect-url {
	margin-block-start: var(--spacing--4xs);
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}

/* The trust checkbox anchors the left edge of the row and keeps its full label
   width, so the button group is what drops to a second line when space runs out. */
.footer-actions {
	display: flex;
	flex-direction: row;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--sm);

	/* The auto margin is what right-aligns the buttons, on both a shared line and a
	   wrapped one, and when there is no checkbox at all (first-party, error). */
	.button-group {
		display: flex;
		align-items: center;
		margin-inline-start: auto;
		gap: var(--spacing--2xs);
	}
}

/* Tone the label down to match the note it refers to; the checkbox's own default is
   the darker body color. */
.trust-confirm label {
	color: var(--text-color--subtle);
}
</style>
