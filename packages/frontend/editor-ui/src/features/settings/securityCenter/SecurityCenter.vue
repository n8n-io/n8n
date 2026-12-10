<script lang="ts" setup>
import type {
	SecurityCenterOverview,
	SecurityCenterRuleSummary,
	SecurityRuleScope,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nEmptyState,
	N8nExternalLink,
	N8nIcon,
	N8nLink,
	N8nLoading2,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nTabs,
	N8nText,
} from '@n8n/design-system';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import * as securityCenterApi from '@n8n/rest-api-client/api/security-center';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import { useAsyncState } from '@vueuse/core';
import { saveAs } from 'file-saver';
import { computed, ref } from 'vue';
import { I18nT } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import TimeAgo from '@/app/components/TimeAgo.vue';
import EmptyTab from '@/features/shared/reports/components/EmptyTab.vue';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import SeverityTag from '@/features/settings/securityCenter/components/SeverityTag.vue';
import { SECURITY_DOCUMENTATION_URL } from '@/features/settings/securityCenter/constants';
import { STATE_LABEL_KEYS } from '@/features/settings/securityCenter/securityCenterLabels';
import { useBannersStore } from '@/features/shared/banners/banners.store';

const i18n = useI18n();
const rootStore = useRootStore();
const rbacStore = useRBACStore();
const settingsStore = useSettingsStore();
const bannersStore = useBannersStore();
const toast = useToast();

useDocumentTitle().set(i18n.baseText('settings.securityCenter'));

// The tabs use the scope names, so a rule goes to the tab of its scope.
const currentTab = ref<SecurityRuleScope>('workflow');

const canRefresh = computed(() => rbacStore.hasScope('securityCenter:manage'));

const {
	state: overview,
	isLoading,
	error: loadError,
	execute,
} = useAsyncState<SecurityCenterOverview | undefined, [boolean?]>(
	async (refresh = false) => {
		if (!refresh) return await securityCenterApi.getSecurityRules(rootStore.restApiContext);

		const result = await securityCenterApi.refreshSecurityRules(rootStore.restApiContext);
		// A rule can get a decision in the refresh, which can show or hide a banner.
		await settingsStore.getModuleSettings();
		bannersStore.loadSecurityRuleBanners();
		return result;
	},
	undefined,
	{
		// Keep the rules on screen while a refresh runs, and after a failed refresh.
		resetOnExecute: false,
		onSuccess: (result) => {
			// Open the tab that has items when the other one has none, as in the migration report.
			if (result && rulesOf(result, 'workflow').length === 0 && rulesOf(result, 'instance').length)
				currentTab.value = 'instance';
		},
		// Without rules on screen, the page shows the error with a retry instead.
		onError: (error) => {
			if (overview.value) {
				toast.showError(error, i18n.baseText('settings.securityCenter.loadError'));
			}
		},
	},
);

function rulesOf(result: SecurityCenterOverview, scope: SecurityRuleScope) {
	return result.rules.filter((rule) => rule.scope === scope);
}

const workflowRules = computed(() => (overview.value ? rulesOf(overview.value, 'workflow') : []));
const instanceRules = computed(() => (overview.value ? rulesOf(overview.value, 'instance') : []));
const currentRules = computed(() =>
	currentTab.value === 'workflow' ? workflowRules.value : instanceRules.value,
);

// A tab without rules has nothing to fix, so it tells the user so.
const emptyState = computed(() =>
	currentTab.value === 'workflow'
		? {
				heading: i18n.baseText('settings.securityCenter.emptyWorkflowIssues.title'),
				description: i18n.baseText('settings.securityCenter.emptyWorkflowIssues.description'),
			}
		: {
				heading: i18n.baseText('settings.securityCenter.emptyInstanceIssues.title'),
				description: i18n.baseText('settings.securityCenter.emptyInstanceIssues.description'),
			},
);

// The tab count shows the items that need action, as the migration report counts its open rules.
function actionCount(rules: SecurityCenterRuleSummary[]) {
	const count = rules.filter((rule) => rule.state === 'actionRecommended').length;
	return count ? String(count) : undefined;
}

const tabs = computed(() => [
	{
		label: i18n.baseText('settings.securityCenter.tabs.workflowIssues'),
		value: 'workflow' as const,
		tag: actionCount(workflowRules.value),
	},
	{
		label: i18n.baseText('settings.securityCenter.tabs.instanceIssues'),
		value: 'instance' as const,
		tag: actionCount(instanceRules.value),
	},
]);

async function refresh() {
	await execute(0, true);
}

async function retry() {
	await execute(0, false);
}

const isExporting = ref(false);

// The server builds and names the file, as in the migration report.
async function exportOverview() {
	isExporting.value = true;
	try {
		const { blob, filename } = await securityCenterApi.exportSecurityRules(
			rootStore.restApiContext,
		);
		saveAs(blob, filename);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.securityCenter.export.error.title'));
	} finally {
		isExporting.value = false;
	}
}

function ruleRoute(ruleId: string) {
	return { name: VIEWS.SECURITY_CENTER_RULE, params: { ruleId } };
}

function affectedCountLabel(rule: SecurityCenterRuleSummary) {
	return i18n.baseText('settings.securityCenter.affectedCount', {
		adjustToNumber: rule.affectedWorkflowCount,
		interpolate: { count: String(rule.affectedWorkflowCount) },
	});
}
</script>

<template>
	<N8nSettingsLayout>
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.securityCenter')"
			:description="i18n.baseText('settings.securityCenter.description')"
			:docs-url="SECURITY_DOCUMENTATION_URL"
		/>

		<div :class="$style.actionBar">
			<N8nTabs v-model="currentTab" :options="tabs" :class="$style.tabs" />
			<div :class="$style.refreshGroup">
				<N8nText
					v-if="overview?.lastScannedAt"
					size="small"
					color="text-light"
					:class="$style.noLineBreak"
					data-test-id="security-center-last-updated"
				>
					<I18nT keypath="settings.securityCenter.lastUpdated" tag="span" scope="global">
						<template #time>
							<TimeAgo :date="overview.lastScannedAt" />
						</template>
					</I18nT>
				</N8nText>
				<N8nText
					v-else-if="overview"
					size="small"
					color="text-light"
					:class="$style.noLineBreak"
					data-test-id="security-center-last-updated"
				>
					{{ i18n.baseText('settings.securityCenter.neverUpdated') }}
				</N8nText>
				<N8nButton
					variant="outline"
					:label="i18n.baseText('settings.securityCenter.exportButton')"
					icon="download"
					:loading="isExporting"
					:disabled="isLoading || isExporting || !overview"
					data-test-id="security-center-export"
					@click="exportOverview"
				/>
				<N8nButton
					v-if="canRefresh"
					variant="outline"
					:label="i18n.baseText('settings.securityCenter.refreshButton')"
					icon="refresh-cw"
					:loading="isLoading"
					:disabled="isLoading"
					data-test-id="security-center-refresh"
					@click="refresh"
				/>
			</div>
		</div>

		<EmptyTab
			v-if="!overview && loadError && !isLoading"
			data-test-id="security-center-load-failed"
		>
			<template #title>
				{{ i18n.baseText('settings.securityCenter.loadFailed.title') }}
			</template>
			<template #description>
				{{ i18n.baseText('settings.securityCenter.loadFailed.description') }}
			</template>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('settings.securityCenter.detail.retry')"
				data-test-id="security-center-retry"
				@click="retry"
			/>
		</EmptyTab>

		<N8nSettingsRowGroup v-else-if="!overview">
			<N8nSettingsRow v-for="i in 3" :key="i">
				<template #info>
					<N8nLoading2 variant="p" :rows="3" />
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>

		<N8nEmptyState
			v-else-if="currentRules.length === 0"
			:icon="{ type: 'icon', value: 'shield-check' }"
			:heading="emptyState.heading"
			:description="emptyState.description"
			hide-border
			:data-test-id="`security-center-empty-${currentTab}`"
		/>

		<N8nSettingsRowGroup v-else :data-test-id="`security-center-rules-${currentTab}`">
			<N8nSettingsRow
				v-for="rule in currentRules"
				:key="rule.ruleId"
				:data-test-id="`security-center-rule-${rule.ruleId}`"
			>
				<template #info>
					<div :class="$style.titleRow">
						<N8nText tag="h3" size="medium" color="text-dark" bold>
							<RouterLink
								:to="ruleRoute(rule.ruleId)"
								:class="$style.titleLink"
								data-test-id="security-center-rule-link"
							>
								{{ rule.title }}
							</RouterLink>
						</N8nText>
						<SeverityTag :severity="rule.severity" />
					</div>
					<N8nText tag="p" color="text-base">
						{{ rule.description }}
						<N8nExternalLink
							v-if="rule.documentationUrl"
							inline
							size="small"
							:href="rule.documentationUrl"
							>{{ i18n.baseText('settings.securityCenter.documentation') }}</N8nExternalLink
						>
					</N8nText>
					<!-- An item without a state line needs action: the link on the right opens it. -->
					<N8nText
						v-if="rule.state !== 'actionRecommended'"
						tag="p"
						size="small"
						color="text-light"
						data-test-id="security-center-rule-state"
					>
						{{ i18n.baseText(STATE_LABEL_KEYS[rule.state]) }}
					</N8nText>
				</template>
				<template #action>
					<N8nLink
						theme="text"
						:to="ruleRoute(rule.ruleId)"
						:aria-label="rule.title"
						data-test-id="security-center-rule-count"
					>
						<span :class="$style.countLink">
							<!-- An instance rule has no affected workflows to count. -->
							<template v-if="rule.scope === 'workflow'">{{ affectedCountLabel(rule) }}</template>
							<N8nIcon icon="chevron-right" :size="24" />
						</span>
					</N8nLink>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>
	</N8nSettingsLayout>
</template>

<style lang="scss" module>
.actionBar {
	display: flex;
	flex-wrap: wrap;
	justify-content: space-between;
	align-items: center;
	row-gap: var(--spacing--xs);
	margin-bottom: var(--spacing--sm);
}

/* N8nTabs fills the row by default. That would push the buttons to their own line at every width. */
.actionBar .tabs {
	width: auto;
	max-width: 100%;
}

.refreshGroup {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.noLineBreak {
	white-space: nowrap;
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.titleRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-bottom: var(--spacing--4xs);
}

.titleLink {
	color: inherit;
}

.countLink {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	white-space: nowrap;
}
</style>
