<script setup lang="ts">
import {
	APP_SHIELD_SEVERITIES,
	type AppShieldReport,
	type AppShieldReportedFinding,
	type AppShieldSeverity,
} from '@n8n/api-types';
import { N8nBadge, N8nCallout, N8nLink, N8nText, type BadgeVariant } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

const props = defineProps<{
	report: AppShieldReport;
	/** Lets a control name the summary as the reason that it is unavailable. */
	summaryId?: string;
}>();

const i18n = useI18n();

const SEVERITY_BADGE: Record<AppShieldSeverity, BadgeVariant> = {
	critical: 'danger',
	high: 'danger',
	medium: 'warning',
	low: 'subtle',
	info: 'subtle',
};

const KNOWN_PROVIDERS: Record<string, BaseTextKey> = {
	webhook: 'apps.shield.provider.webhook',
};

function bySeverity(a: AppShieldReportedFinding, b: AppShieldReportedFinding) {
	return APP_SHIELD_SEVERITIES.indexOf(b.severity) - APP_SHIELD_SEVERITIES.indexOf(a.severity);
}

const blocking = computed(() => props.report.findings.filter((f) => f.blocking).sort(bySeverity));
const other = computed(() => props.report.findings.filter((f) => !f.blocking).sort(bySeverity));
const hasFailures = computed(() => props.report.failures.length > 0);

const sections = computed(() =>
	[
		{ key: 'blocking', title: 'apps.shield.section.blocking' as const, items: blocking.value },
		{ key: 'other', title: 'apps.shield.section.other' as const, items: other.value },
	].filter(({ items }) => items.length > 0),
);

function providerName(provider: string) {
	const key = KNOWN_PROVIDERS[provider];
	return key ? i18n.baseText(key) : provider;
}

function location(finding: AppShieldReportedFinding) {
	if (!finding.file) return null;
	return finding.line ? `${finding.file}:${finding.line}` : finding.file;
}
</script>

<template>
	<div :class="$style.root" data-test-id="app-shield-findings">
		<N8nCallout :id="summaryId" theme="danger" data-test-id="app-shield-summary">
			{{
				i18n.baseText(hasFailures ? 'apps.shield.summary.failed' : 'apps.shield.summary.blocked', {
					interpolate: {
						threshold: i18n.baseText(`apps.shield.severity.${report.threshold}`),
					},
				})
			}}
		</N8nCallout>
		<div :class="$style.content">
			<ul v-if="hasFailures" :class="$style.list" data-test-id="app-shield-failures">
				<li
					v-for="failure in report.failures"
					:key="failure.provider"
					:class="$style.item"
					:data-test-id="`app-shield-failure-${failure.provider}`"
				>
					<N8nText bold>{{ providerName(failure.provider) }}</N8nText>
					<N8nText size="small" color="text-base">{{ failure.reason }}</N8nText>
				</li>
			</ul>
			<section
				v-for="section in sections"
				:key="section.key"
				:class="$style.section"
				:data-test-id="`app-shield-section-${section.key}`"
			>
				<N8nText size="small" bold color="text-dark">
					{{
						i18n.baseText(section.title, {
							interpolate: { count: String(section.items.length) },
						})
					}}
				</N8nText>
				<ul :class="$style.list">
					<li
						v-for="(finding, index) in section.items"
						:key="`${finding.provider}-${finding.ruleId ?? finding.title}-${index}`"
						:class="$style.item"
						data-test-id="app-shield-finding"
					>
						<div :class="$style.heading">
							<N8nBadge
								:variant="SEVERITY_BADGE[finding.severity]"
								data-test-id="app-shield-finding-severity"
							>
								{{ i18n.baseText(`apps.shield.severity.${finding.severity}`) }}
							</N8nBadge>
							<N8nText bold>{{ finding.title }}</N8nText>
						</div>
						<!-- Each separator sits with the item after it, so a wrapped line never starts or ends with one. -->
						<div :class="$style.meta">
							<span v-if="location(finding)" :class="$style.metaItem">
								<N8nText
									size="small"
									color="text-light"
									:class="$style.location"
									data-test-id="app-shield-finding-location"
								>
									{{ location(finding) }}
								</N8nText>
							</span>
							<span :class="$style.metaItem">
								<N8nText
									v-if="location(finding)"
									size="small"
									color="text-light"
									aria-hidden="true"
								>
									·
								</N8nText>
								<N8nText size="small" color="text-light" data-test-id="app-shield-finding-source">
									{{ finding.tool ?? providerName(finding.provider) }}
								</N8nText>
							</span>
							<span v-if="finding.url || finding.ruleId" :class="$style.metaItem">
								<N8nText size="small" color="text-light" aria-hidden="true">·</N8nText>
								<N8nLink
									v-if="finding.url"
									:to="finding.url"
									new-window
									size="small"
									data-test-id="app-shield-finding-link"
								>
									{{ finding.ruleId ?? i18n.baseText('apps.shield.finding.details') }}
								</N8nLink>
								<N8nText v-else size="small" color="text-light">
									{{ finding.ruleId }}
								</N8nText>
							</span>
						</div>
						<N8nText v-if="finding.description" size="small" color="text-base">
							{{ finding.description }}
						</N8nText>
					</li>
				</ul>
			</section>
		</div>
	</div>
</template>

<style lang="scss" module>
.root {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.content,
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.item {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
}

.heading,
.meta {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--3xs);
}

.metaItem {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
	overflow-wrap: anywhere;
}

.location {
	font-family: var(--font-family--monospace);
}
</style>
