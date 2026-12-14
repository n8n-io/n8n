<script lang="ts" setup>
import {
	N8nAnimatedCollapsibleContent,
	N8nButton,
	N8nCount,
	N8nExternalLink,
	N8nIcon,
	N8nLink,
	N8nSettingsLayout,
	N8nSettingsPageHeader,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nTabs,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { CollapsibleRoot, CollapsibleTrigger } from 'reka-ui';
import { VIEWS } from '@n8n/frontend-constants/views';
import * as breakingChangesApi from '@n8n/rest-api-client/api/breaking-changes';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useAsyncState, useTimeoutFn } from '@vueuse/core';
import { computed, ref, useCssModule, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { RouterLink } from 'vue-router';
import orderBy from 'lodash/orderBy';
import ImpactTag from './components/ImpactTag.vue';
import EmptyTab from './components/EmptyTab.vue';
import TimeAgo from '@/app/components/TimeAgo.vue';
import { useI18n } from '@n8n/i18n';
import { MIGRATION_REPORT_TARGET_VERSION } from '@n8n/api-types';
import type { BreakingChangeLightReportResult, BreakingChangeRuleImpact } from '@n8n/api-types';
import { useDocumentTitle } from '@/app/composables/useDocumentTitle';
import { BREAKING_CHANGES_DOCUMENTATION_URL, TARGET_VERSION_DISPLAY } from './constants';
import { hasPermission } from '@/app/utils/rbac/permissions';
import { useToast } from '@n8n/composables/useToast';
import { saveAs } from 'file-saver';

const $style = useCssModule();
const rootStore = useRootStore();
const i18n = useI18n();
const toast = useToast();

useDocumentTitle().set(i18n.baseText('settings.migrationReport'));

const currentTab = ref('workflow-issues');

// A user who can edit every workflow sees the whole instance and may refresh it.
// Everyone else sees the workflows they can edit, and the instance issues are not theirs.
const canManageReport = hasPermission(['rbac'], { rbac: { scope: 'workflow:update' } });

const versionQuery = MIGRATION_REPORT_TARGET_VERSION
	? { version: MIGRATION_REPORT_TARGET_VERSION }
	: undefined;

type WorkflowRuleResult = BreakingChangeLightReportResult['report']['workflowResults'][number];

// A rule with only won't fix findings has no open findings left, so it counts as resolved.
function isOpenRule(rule: WorkflowRuleResult) {
	return rule.nbAffectedWorkflows > 0;
}

const { state, isLoading, execute } = useAsyncState(async (refresh: boolean = false) => {
	if (refresh) {
		const response = await breakingChangesApi.refreshReport(rootStore.restApiContext, versionQuery);
		// set tab based on available issues
		if (
			!response.report.workflowResults.some(isOpenRule) &&
			response.report.instanceResults.length > 0
		) {
			currentTab.value = 'instance-issues';
		}

		return response;
	}
	return await breakingChangesApi.getReport(rootStore.restApiContext, versionQuery);
}, undefined);

// A scan on a large instance can take several seconds, so tell the user it is still running.
const isSlowLoading = ref(false);
const slowLoadingTimer = useTimeoutFn(() => (isSlowLoading.value = true), 5000, {
	immediate: false,
});
watch(
	isLoading,
	(loading) => {
		isSlowLoading.value = false;
		if (loading) slowLoadingTimer.start();
		else slowLoadingTimer.stop();
	},
	{ immediate: true },
);

const openWorkflowRulesCount = computed(
	() => state.value?.report.workflowResults.filter(isOpenRule).length ?? 0,
);

async function refreshReport() {
	await execute(0, true);
}

const isExporting = ref(false);

// The server builds and names the file, so an instance without telemetry can still share its counts.
async function exportReport() {
	isExporting.value = true;
	try {
		const { blob, filename } = await breakingChangesApi.exportReport(
			rootStore.restApiContext,
			versionQuery,
		);
		saveAs(blob, filename);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.migrationReport.export.error.title'));
	} finally {
		isExporting.value = false;
	}
}

const tabs = computed(() => {
	const workflowIssues = {
		label: i18n.baseText('settings.migrationReport.tabs.workflowIssues'),
		value: 'workflow-issues',
	};
	if (!canManageReport) return [workflowIssues];
	return [
		workflowIssues,
		{
			label: i18n.baseText('settings.migrationReport.tabs.instanceIssues'),
			value: 'instance-issues',
		},
	];
});

const workflowTooltips = computed<Record<BreakingChangeRuleImpact, string>>(() => ({
	upgradeBlocked: i18n.baseText('settings.migrationReport.workflowTooltip.upgradeBlocked'),
	executionsFail: i18n.baseText('settings.migrationReport.workflowTooltip.executionsFail'),
	executionsMightFail: i18n.baseText(
		'settings.migrationReport.workflowTooltip.executionsMightFail',
	),
	behaviorChanges: i18n.baseText('settings.migrationReport.workflowTooltip.behaviorChanges'),
	capabilityRemoved: i18n.baseText('settings.migrationReport.workflowTooltip.capabilityRemoved'),
}));

const instanceTooltips = computed<Record<BreakingChangeRuleImpact, string>>(() => ({
	upgradeBlocked: i18n.baseText('settings.migrationReport.instanceTooltip.upgradeBlocked'),
	executionsFail: i18n.baseText('settings.migrationReport.instanceTooltip.executionsFail'),
	executionsMightFail: i18n.baseText(
		'settings.migrationReport.instanceTooltip.executionsMightFail',
	),
	behaviorChanges: i18n.baseText('settings.migrationReport.instanceTooltip.behaviorChanges'),
	capabilityRemoved: i18n.baseText('settings.migrationReport.instanceTooltip.capabilityRemoved'),
}));

const compatibleWorkflowsCount = computed(() => {
	if (!state.value) return 0;
	return state.value.totalWorkflows - state.value.totalAffectedWorkflows;
});

const compatiblePercentage = computed(() => {
	const total = state.value?.totalWorkflows ?? 0;
	if (total === 0) return 0;
	// Floor so the bar only fills once every workflow is compatible
	return Math.floor((compatibleWorkflowsCount.value / total) * 100);
});

const progressLabel = computed(() =>
	i18n.baseText('settings.migrationReport.progress.label', {
		interpolate: {
			compatibleCount: compatibleWorkflowsCount.value.toLocaleString(),
			totalCount: (state.value?.totalWorkflows ?? 0).toLocaleString(),
		},
	}),
);

function ruleDetailRoute(ruleId: string) {
	return { name: VIEWS.MIGRATION_RULE_REPORT, params: { migrationRuleId: ruleId } };
}

// Impact order: the impact that blocks the update comes first, the one with no
// runtime effect comes last.
const impactOrder: Record<BreakingChangeRuleImpact, number> = {
	upgradeBlocked: 0,
	executionsFail: 1,
	executionsMightFail: 2,
	behaviorChanges: 3,
	capabilityRemoved: 4,
};

// Resolved rules get their own section below the open ones. They stay listed so a
// user can open them and undo a won't fix.
const workflowRuleGroups = computed(() => {
	const sorted = orderBy(
		state.value?.report.workflowResults ?? [],
		[(issue) => impactOrder[issue.ruleImpact]],
		['asc'],
	);
	return [
		{ key: 'open', rules: sorted.filter(isOpenRule) },
		{
			key: 'resolved',
			collapsible: true,
			description: i18n.baseText('settings.migrationReport.resolvedRules.description'),
			testId: 'migration-resolved-rules',
			rules: sorted.filter((issue) => !isOpenRule(issue)),
		},
	].filter((group) => group.rules.length > 0);
});

// Resolved rules stay out of the way until the user asks for them.
const showResolvedRules = ref(false);

const sortedInstanceResults = computed(() => {
	if (!state.value?.report.instanceResults) return [];
	return orderBy(
		state.value.report.instanceResults,
		[(issue) => impactOrder[issue.ruleImpact]],
		['asc'],
	);
});
</script>

<template>
	<N8nSettingsLayout :class="$style.layout">
		<N8nSettingsPageHeader
			:title="i18n.baseText('settings.migrationReport')"
			:description="
				i18n.baseText('settings.migrationReport.description', {
					interpolate: {
						compatibleCount: compatibleWorkflowsCount.toLocaleString(),
						totalCount: (state?.totalWorkflows ?? 0).toLocaleString(),
						version: TARGET_VERSION_DISPLAY,
					},
				})
			"
			:docs-url="BREAKING_CHANGES_DOCUMENTATION_URL"
			:docs-label="i18n.baseText('settings.migrationReport.documentationLink')"
			docs-leading-text=""
		/>
		<div>
			<N8nText
				v-if="!canManageReport"
				tag="p"
				size="small"
				color="text-light"
				class="mb-s"
				data-test-id="migration-report-scope-note"
			>
				{{ i18n.baseText('settings.migrationReport.scopeNote') }}
			</N8nText>
			<div v-if="state" :class="$style.Progress">
				<div
					:class="$style.ProgressTrack"
					role="progressbar"
					:aria-valuenow="compatiblePercentage"
					aria-valuemin="0"
					aria-valuemax="100"
					:aria-label="progressLabel"
					data-test-id="migration-report-progress"
				>
					<div :class="$style.ProgressFill" :style="{ width: `${compatiblePercentage}%` }" />
				</div>
				<N8nText size="medium" color="text-base" :class="$style.NoLineBreak">
					{{ progressLabel }}
				</N8nText>
			</div>
			<div :class="$style.ActionBar">
				<N8nTabs
					v-model="currentTab"
					:options="tabs"
					:class="$style.Tabs"
					style="--n8n-tabs--height: var(--height--lg); --n8n-tabs--tab--gap: var(--spacing--3xs)"
				>
					<template #trailing="{ option }">
						<N8nCount
							v-if="option.value === 'workflow-issues' && openWorkflowRulesCount > 0"
							:count="openWorkflowRulesCount"
						/>
						<N8nCount
							v-else-if="option.value === 'instance-issues' && state?.report.instanceResults.length"
							:count="state.report.instanceResults.length"
						/>
					</template>
				</N8nTabs>
				<div :class="$style.RefreshGroup">
					<N8nText
						v-if="state?.report.generatedAt"
						size="small"
						color="text-light"
						:class="$style.NoLineBreak"
						data-test-id="migration-report-last-updated"
					>
						<I18nT keypath="settings.migrationReport.lastUpdated" tag="span" scope="global">
							<template #time>
								<TimeAgo :date="state.report.generatedAt.toString()" />
							</template>
						</I18nT>
					</N8nText>
					<N8nText
						v-else-if="state"
						size="small"
						color="text-light"
						:class="$style.NoLineBreak"
						data-test-id="migration-report-last-updated"
					>
						{{ i18n.baseText('settings.migrationReport.neverUpdated') }}
					</N8nText>
					<N8nButton
						variant="outline"
						:label="i18n.baseText('settings.migrationReport.exportButton')"
						icon="download"
						:loading="isExporting"
						:disabled="isLoading || isExporting || !state"
						data-test-id="migration-report-export"
						@click="exportReport"
					/>
					<N8nButton
						v-if="canManageReport"
						variant="outline"
						:label="i18n.baseText('settings.migrationReport.refreshButton')"
						icon="refresh-cw"
						:loading="isLoading"
						:disabled="isLoading"
						@click="refreshReport"
					/>
				</div>
			</div>

			<div v-if="isLoading" :class="$style.LoadingContainer">
				<N8nSettingsRowGroup>
					<N8nSettingsRow v-for="i in 4" :key="i">
						<template #info>
							<N8nLoading variant="p" :rows="3" :class="$style.PLoading"></N8nLoading>
						</template>
						<template #action>
							<N8nLoading variant="button"></N8nLoading>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
				<div
					v-if="isSlowLoading"
					:class="$style.SlowLoadingOverlay"
					role="status"
					data-test-id="migration-report-slow-loading"
				>
					<N8nText tag="p" size="medium" color="text-dark" bold>
						{{ i18n.baseText('settings.migrationReport.slowLoading.title') }}
					</N8nText>
					<N8nText tag="p" size="small" color="text-base">
						{{ i18n.baseText('settings.migrationReport.slowLoading.description') }}
					</N8nText>
				</div>
			</div>
			<template v-else-if="currentTab === 'workflow-issues'">
				<template v-if="state && openWorkflowRulesCount === 0">
					<EmptyTab>
						<template #title>{{
							i18n.baseText('settings.migrationReport.emptyWorkflowIssues.title')
						}}</template>
						<template #description>{{
							i18n.baseText('settings.migrationReport.emptyWorkflowIssues.description', {
								interpolate: { version: TARGET_VERSION_DISPLAY },
							})
						}}</template>
					</EmptyTab>
				</template>
				<CollapsibleRoot
					v-for="group in workflowRuleGroups"
					:key="group.key"
					as-child
					:open="!group.collapsible || showResolvedRules"
					@update:open="showResolvedRules = $event"
				>
					<N8nSettingsSection :data-test-id="group.testId">
						<template v-if="group.collapsible" #title>
							<N8nText tag="h2" size="medium">
								<CollapsibleTrigger as-child>
									<N8nButton
										variant="ghost"
										size="small"
										:icon="showResolvedRules ? 'chevron-down' : 'chevron-right'"
									>
										{{
											showResolvedRules
												? i18n.baseText('settings.migrationReport.resolvedRules.hide')
												: i18n.baseText('settings.migrationReport.resolvedRules.show', {
														adjustToNumber: group.rules.length,
														interpolate: { count: group.rules.length },
													})
										}}
									</N8nButton>
								</CollapsibleTrigger>
							</N8nText>
						</template>
						<template v-if="group.description" #description>
							<N8nAnimatedCollapsibleContent>
								<N8nText size="small" color="text-base">{{ group.description }}</N8nText>
							</N8nAnimatedCollapsibleContent>
						</template>
						<N8nAnimatedCollapsibleContent>
							<N8nSettingsRowGroup>
								<N8nSettingsRow v-for="issue in group.rules" :key="issue.ruleId">
									<template #info>
										<div :class="$style.CardTitleContainer">
											<N8nText tag="h3" size="medium" color="text-dark" bold>
												<RouterLink
													:to="ruleDetailRoute(issue.ruleId)"
													:class="$style.TitleLink"
													data-test-id="migration-rule-title-link"
												>
													{{ issue.ruleTitle }}
												</RouterLink>
											</N8nText>
											<N8nTooltip
												:content="workflowTooltips[issue.ruleImpact]"
												placement="top"
												:enterable="false"
											>
												<ImpactTag :impact="issue.ruleImpact" />
											</N8nTooltip>
										</div>
										<N8nText tag="p" color="text-base">
											{{ issue.ruleDescription
											}}{{ issue.ruleDescription.endsWith('.') ? '' : '.' }}
											<N8nExternalLink
												v-if="issue.ruleDocumentationUrl"
												inline
												size="small"
												:href="issue.ruleDocumentationUrl"
												>{{
													i18n.baseText('settings.migrationReport.documentation')
												}}</N8nExternalLink
											>
										</N8nText>
										<div :class="$style.FindingCounts" data-test-id="migration-rule-finding-counts">
											<N8nText
												v-if="issue.nbAffectedWorkflows > 0"
												size="small"
												color="text-light"
												:class="$style.FindingCount"
											>
												<span :class="[$style.FindingCountDot, $style.open]" />
												{{
													i18n.baseText('settings.migrationReport.findingCount.open', {
														interpolate: { count: issue.nbAffectedWorkflows },
													})
												}}
											</N8nText>
											<N8nText
												v-if="issue.nbWontFixWorkflows > 0"
												size="small"
												color="text-light"
												:class="$style.FindingCount"
											>
												<span :class="[$style.FindingCountDot, $style.wontFix]" />
												{{
													i18n.baseText('settings.migrationReport.findingCount.wontFix', {
														interpolate: { count: issue.nbWontFixWorkflows },
													})
												}}
											</N8nText>
										</div>
									</template>
									<template #action>
										<N8nLink
											:class="$style.NoLineBreak"
											theme="text"
											:to="ruleDetailRoute(issue.ruleId)"
										>
											<span :class="$style.NoLineBreak">
												{{
													isOpenRule(issue)
														? i18n.baseText('settings.migrationReport.workflowsCount', {
																interpolate: { count: issue.nbAffectedWorkflows },
															})
														: i18n.baseText('settings.migrationReport.resolved')
												}}
												<N8nIcon icon="chevron-right" :size="24" />
											</span>
										</N8nLink>
									</template>
								</N8nSettingsRow>
							</N8nSettingsRowGroup>
						</N8nAnimatedCollapsibleContent>
					</N8nSettingsSection>
				</CollapsibleRoot>
			</template>
			<template v-else-if="currentTab === 'instance-issues'">
				<template v-if="state?.report.instanceResults.length === 0">
					<EmptyTab>
						<template #title>{{
							i18n.baseText('settings.migrationReport.emptyInstanceIssues.title')
						}}</template>
						<template #description>{{
							i18n.baseText('settings.migrationReport.emptyInstanceIssues.description', {
								interpolate: { version: TARGET_VERSION_DISPLAY },
							})
						}}</template>
					</EmptyTab>
				</template>
				<N8nSettingsRowGroup v-else>
					<N8nSettingsRow v-for="issue in sortedInstanceResults" :key="issue.ruleId">
						<template #info>
							<div :class="$style.CardTitleContainer">
								<N8nText tag="h3">{{ issue.ruleTitle }}</N8nText>
								<N8nTooltip
									:content="instanceTooltips[issue.ruleImpact]"
									placement="top"
									:enterable="false"
								>
									<ImpactTag :impact="issue.ruleImpact" />
								</N8nTooltip>
							</div>
							<N8nText tag="p" color="text-base">
								{{ issue.ruleDescription }}{{ issue.ruleDescription.endsWith('.') ? '' : '.' }}
								<N8nExternalLink
									v-if="issue.ruleDocumentationUrl"
									inline
									size="small"
									:href="issue.ruleDocumentationUrl"
									>{{ i18n.baseText('settings.migrationReport.documentation') }}</N8nExternalLink
								>
							</N8nText>
						</template>
					</N8nSettingsRow>
				</N8nSettingsRowGroup>
			</template>
		</div>
	</N8nSettingsLayout>
</template>

<style module>
/* Collapse the layout's own top inset; the settings shell already pads the page top. */
.layout {
	padding-top: 0;
}

.CardTitleContainer {
	display: flex;
	align-items: center;
	margin-bottom: var(--spacing--2xs);
	gap: var(--spacing--2xs);
}

.NoLineBreak {
	white-space: nowrap;
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.Progress {
	display: flex;
	align-items: center;
	gap: var(--spacing--lg);
	margin-bottom: var(--spacing--xl);
}

.ProgressTrack {
	flex: 1;
	height: var(--height--5xs);
	border-radius: var(--radius--3xs);
	background-color: var(--color--foreground--tint-1);
	overflow: hidden;
}

.ProgressFill {
	height: 100%;
	border-radius: inherit;
	background-color: var(--color--primary);
}

.ActionBar {
	display: flex;
	flex-wrap: wrap;
	justify-content: space-between;
	align-items: center;
	row-gap: var(--spacing--xs);
	margin-bottom: var(--spacing--sm);
}

/* N8nTabs fills the row by default. That would push the refresh group to its own line at every width. */
.ActionBar .Tabs {
	width: auto;
	max-width: 100%;
}

.RefreshGroup {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--xs);
}

.LoadingContainer {
	position: relative;
}

.SlowLoadingOverlay {
	position: absolute;
	top: 50%;
	left: 50%;
	transform: translate(-50%, -50%);
	padding: var(--spacing--sm) var(--spacing--lg);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--color--background--light-3);
	text-align: center;
}

.PLoading {
	:global(.el-skeleton__p) {
		margin-top: 0;
	}
}

.TitleLink {
	color: inherit;
	text-decoration: none;

	&:hover {
		color: var(--color--primary);
	}
}

.FindingCounts {
	display: flex;
	gap: var(--spacing--sm);
	margin-top: var(--spacing--2xs);
}

.FindingCount {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}

.FindingCountDot {
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	border-radius: var(--radius--full);

	&.open {
		background-color: var(--text-color--subtler);
	}

	&.wontFix {
		background-color: var(--icon-color--warning);
	}
}
</style>
