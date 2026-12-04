<script setup lang="ts">
import type { CatalogActionDto, IntegrationDetailDto } from '@n8n/connectors-manifest';
import { N8nBadge, N8nCallout, N8nHeading, N8nIcon, N8nLoading, N8nText } from '@n8n/design-system';
import { computed, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';

import IntegrationIcon from '@/components/IntegrationIcon.vue';
import IntegrationTools from '@/components/IntegrationTools.vue';
import PageHeader from '@/components/PageHeader.vue';
import type { ProvenanceKind } from '@/components/ProvenanceBadge.vue';
import ProvenanceBadge from '@/components/ProvenanceBadge.vue';
import SectionCard from '@/components/SectionCard.vue';
import { useCatalog } from '@/composables/useCatalog';
import { t } from '@/i18n';
import { groupLabel } from '@/utils/labels';

const props = defineProps<{ slug: string }>();

const { getIntegration } = useCatalog();

const integration = ref<IntegrationDetailDto | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);

watch(
	() => props.slug,
	async (slug) => {
		loading.value = true;
		error.value = null;
		try {
			integration.value = await getIntegration(slug, true);
		} catch (e) {
			error.value = e instanceof Error ? e.message : String(e);
		} finally {
			loading.value = false;
		}
	},
	{ immediate: true },
);

const actionGroups = computed(() => {
	const groups = new Map<string, CatalogActionDto[]>();
	for (const action of integration.value?.actions ?? []) {
		groups.set(action.group, [...(groups.get(action.group) ?? []), action]);
	}
	return [...groups.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([group, actions]) => ({ group, actions }));
});

const changeKind: Record<CatalogActionDto['change'], ProvenanceKind> = {
	original: 'source',
	added: 'added',
	replaced: 'replaced',
};

function authTitle(methodId: string) {
	return integration.value?.auth.find((method) => method.id === methodId)?.title ?? methodId;
}
</script>

<template>
	<div>
		<RouterLink :to="{ name: 'catalog' }" :class="$style.back">
			<N8nIcon icon="arrow-left" size="small" />
			<N8nText size="small">{{ t('integration.back') }}</N8nText>
		</RouterLink>

		<N8nLoading v-if="loading" :rows="6" />
		<N8nCallout v-else-if="error" theme="danger">{{ error }}</N8nCallout>
		<div v-else-if="integration" :class="$style.page">
			<PageHeader :title="integration.title" :description="integration.description">
				<template #before>
					<IntegrationIcon
						:icon-url="integration.iconUrl"
						:title="integration.title"
						size="large"
						:class="$style.headerIcon"
					/>
				</template>
			</PageHeader>

			<div :class="$style.headerBadges">
				<N8nBadge variant="subtle" size="small">
					{{ t('catalog.version', { version: integration.version }) }}
				</N8nBadge>
				<N8nBadge variant="subtle" size="small">
					<code>{{ integration.slug }}</code>
				</N8nBadge>
				<ProvenanceBadge kind="source" :by="integration.source" />
				<ProvenanceBadge
					v-for="patch in integration.patchedBy"
					:key="patch.endpointId"
					kind="patched"
					:by="patch"
				/>
			</div>

			<IntegrationTools :slug="integration.slug" />

			<SectionCard
				:title="t('integration.legend.title')"
				:description="t('integration.legend.description')"
			>
				<div :class="$style.legend">
					<div :class="$style.legendItem">
						<ProvenanceBadge kind="source" :by="integration.source" size="xsmall" />
						<N8nText size="small" color="text-light">{{ t('integration.legend.source') }}</N8nText>
					</div>
					<div :class="$style.legendItem">
						<N8nBadge variant="success" leading-icon="plus" size="xsmall">
							{{ t('integration.legend.addedBadge') }}
						</N8nBadge>
						<N8nText size="small" color="text-light">{{ t('integration.legend.added') }}</N8nText>
					</div>
					<div :class="$style.legendItem">
						<N8nBadge variant="warning" leading-icon="pencil" size="xsmall">
							{{ t('integration.legend.replacedBadge') }}
						</N8nBadge>
						<N8nText size="small" color="text-light">
							{{ t('integration.legend.replaced') }}
						</N8nText>
					</div>
					<div :class="$style.legendItem">
						<N8nBadge variant="danger" leading-icon="eye-off" size="xsmall">
							{{ t('integration.legend.removedBadge') }}
						</N8nBadge>
						<N8nText size="small" color="text-light">{{ t('integration.legend.removed') }}</N8nText>
					</div>
				</div>
			</SectionCard>

			<SectionCard :title="t('integration.api.title')">
				<dl :class="$style.facts">
					<template v-if="integration.baseUrl">
						<dt>{{ t('integration.api.baseUrl') }}</dt>
						<dd>
							<code data-test-id="integration-base-url">{{ integration.baseUrl }}</code>
						</dd>
					</template>
					<dt>{{ t('integration.api.allowedHosts') }}</dt>
					<dd :class="$style.inlineList">
						<N8nBadge
							v-for="host in integration.allowedHosts"
							:key="host"
							variant="outline"
							size="small"
							data-test-id="integration-allowed-host"
						>
							<code>{{ host }}</code>
						</N8nBadge>
					</dd>
				</dl>
				<N8nText size="small" color="text-light">{{ t('integration.api.hostsHint') }}</N8nText>
			</SectionCard>

			<SectionCard :title="t('integration.auth.title')">
				<div
					v-for="method in integration.auth"
					:key="method.id"
					:class="$style.authMethod"
					data-test-id="integration-auth-method"
				>
					<div :class="$style.authHeader">
						<N8nText bold>{{ method.title }}</N8nText>
						<N8nBadge variant="subtle" size="xsmall">{{ method.type }}</N8nBadge>
					</div>
					<N8nText v-if="method.description" size="small" color="text-light">
						{{ method.description }}
					</N8nText>
					<N8nText
						v-if="method.type === 'mcpOAuth'"
						size="small"
						color="text-light"
						data-test-id="integration-auth-oauth"
					>
						{{ t('integration.auth.oauth') }}
					</N8nText>
					<dl v-else :class="$style.facts">
						<dt>{{ t('integration.auth.credentialType') }}</dt>
						<dd>
							<code>{{ integration.n8nCredentialTypes[method.id] ?? '—' }}</code>
						</dd>
						<dt>{{ t('integration.auth.fields') }}</dt>
						<dd :class="$style.inlineList">
							<N8nBadge
								v-for="field in method.fields"
								:key="field.name"
								:variant="field.secret ? 'warning' : 'outline'"
								:leading-icon="field.secret ? 'key-round' : undefined"
								size="small"
							>
								{{ field.title }}
								<code>({{ field.name }})</code>
								<template v-if="field.required">*</template>
							</N8nBadge>
						</dd>
					</dl>
				</div>
			</SectionCard>

			<SectionCard
				v-if="integration.actions.length > 0 || integration.removedActions.length > 0"
				:title="t('integration.actions.title', { count: integration.actions.length })"
				:description="t('integration.actions.description')"
				data-test-id="integration-actions"
			>
				<div v-for="group in actionGroups" :key="group.group" :class="$style.group">
					<N8nHeading tag="h3" size="small" bold :class="$style.groupTitle">
						{{ groupLabel(group.group) }}
					</N8nHeading>
					<div
						v-for="action in group.actions"
						:key="action.name"
						:class="[$style.toolRow, action.change !== 'original' && $style[action.change]]"
						data-test-id="integration-action"
					>
						<div :class="$style.toolMain">
							<div :class="$style.toolTitle">
								<N8nText bold>{{ action.title }}</N8nText>
								<code :class="$style.toolName">{{ action.toolName }}</code>
							</div>
							<N8nText size="small" color="text-base">{{ action.description }}</N8nText>
							<code :class="$style.request">
								<span :class="$style.method">{{ action.method }}</span>
								{{ action.path }}
							</code>
						</div>
						<div :class="$style.toolBadges">
							<ProvenanceBadge :kind="changeKind[action.change]" :by="action.origin" />
							<N8nBadge v-if="action.annotations?.readOnlyHint" variant="subtle" size="xsmall">
								{{ t('tools.readOnly') }}
							</N8nBadge>
							<N8nBadge v-if="action.annotations?.destructiveHint" variant="danger" size="xsmall">
								{{ t('tools.destructive') }}
							</N8nBadge>
						</div>
					</div>
				</div>

				<div v-if="integration.removedActions.length" :class="$style.group">
					<N8nHeading tag="h3" size="small" bold :class="$style.groupTitle">
						{{ t('integration.actions.removed') }}
					</N8nHeading>
					<div
						v-for="removed in integration.removedActions"
						:key="removed.name"
						:class="[$style.toolRow, $style.removedRow]"
						data-test-id="integration-removed-action"
					>
						<div :class="$style.toolMain">
							<code :class="[$style.toolName, $style.struck]">
								{{ `${integration.slug}__${removed.name}` }}
							</code>
						</div>
						<div :class="$style.toolBadges">
							<ProvenanceBadge kind="removed" :by="removed.by" />
						</div>
					</div>
				</div>
			</SectionCard>

			<SectionCard
				:title="t('integration.mcp.title')"
				:description="t('integration.mcp.description')"
				data-test-id="integration-mcp"
			>
				<template v-if="integration.mcp">
					<dl :class="$style.facts">
						<dt>{{ t('integration.mcp.url') }}</dt>
						<dd>
							<code>{{ integration.mcp.url }}</code>
						</dd>
						<dt>{{ t('integration.mcp.transport') }}</dt>
						<dd>
							<code>{{ integration.mcp.transport }}</code>
						</dd>
						<dt>{{ t('integration.mcp.auth') }}</dt>
						<dd :class="$style.inlineList">
							<N8nBadge
								v-for="methodId in integration.mcp.auth"
								:key="methodId"
								variant="outline"
								size="small"
							>
								{{ authTitle(methodId) }}
							</N8nBadge>
						</dd>
						<dt>{{ t('integration.mcp.include') }}</dt>
						<dd :class="$style.inlineList">
							<template v-if="integration.mcp.include?.length">
								<N8nBadge
									v-for="name in integration.mcp.include"
									:key="name"
									variant="success"
									size="small"
								>
									<code>{{ name }}</code>
								</N8nBadge>
							</template>
							<N8nText v-else size="small" color="text-light">
								{{ t('integration.mcp.includeAll') }}
							</N8nText>
						</dd>
						<dt>{{ t('integration.mcp.exclude') }}</dt>
						<dd :class="$style.inlineList">
							<template v-if="integration.mcp.exclude?.length">
								<N8nBadge
									v-for="name in integration.mcp.exclude"
									:key="name"
									variant="outline"
									size="small"
								>
									<code>{{ name }}</code>
								</N8nBadge>
							</template>
							<N8nText v-else size="small" color="text-light">{{ t('generic.none') }}</N8nText>
						</dd>
					</dl>
				</template>
				<div v-else-if="integration.mcpRemovedBy" :class="[$style.toolRow, $style.removedRow]">
					<N8nText :class="$style.struck">{{ t('integration.mcp.removed') }}</N8nText>
					<ProvenanceBadge kind="removed" :by="integration.mcpRemovedBy" />
				</div>
				<N8nText v-else size="small" color="text-light">{{ t('integration.mcp.none') }}</N8nText>

				<div v-if="integration.removedMcpTools.length" :class="$style.group">
					<N8nHeading tag="h3" size="small" bold :class="$style.groupTitle">
						{{ t('integration.mcp.removedTools') }}
					</N8nHeading>
					<div
						v-for="removed in integration.removedMcpTools"
						:key="removed.name"
						:class="[$style.toolRow, $style.removedRow]"
						data-test-id="integration-removed-mcp-tool"
					>
						<code :class="[$style.toolName, $style.struck]">{{ removed.name }}</code>
						<ProvenanceBadge kind="removed" :by="removed.by" />
					</div>
				</div>
			</SectionCard>

			<SectionCard
				:title="t('integration.proxy.title')"
				:description="t('integration.proxy.description')"
				data-test-id="integration-proxy"
			>
				<div v-if="integration.proxy" :class="$style.toolRow">
					<div :class="$style.toolMain">
						<code :class="$style.toolName">{{ integration.proxy.toolName }}</code>
						<N8nText v-if="integration.proxy.description" size="small">
							{{ integration.proxy.description }}
						</N8nText>
					</div>
					<N8nBadge :variant="integration.proxy.enabled ? 'success' : 'subtle'" size="small">
						{{ integration.proxy.enabled ? t('generic.enabled') : t('generic.disabled') }}
					</N8nBadge>
				</div>
				<N8nText v-else size="small" color="text-light">{{ t('integration.proxy.none') }}</N8nText>
			</SectionCard>
		</div>
	</div>
</template>

<style module>
.back {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-bottom: var(--spacing--sm);
	color: var(--text-color--subtle);
	text-decoration: none;
}

.back:hover {
	color: var(--text-color);
}

.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.page > header {
	margin-bottom: 0;
}

.headerIcon {
	margin-bottom: var(--spacing--2xs);
}

.headerBadges {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.legend {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
	gap: var(--spacing--xs);
}

.legendItem {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
}

.facts {
	display: grid;
	grid-template-columns: max-content 1fr;
	gap: var(--spacing--2xs) var(--spacing--md);
	margin: 0;
	font-size: var(--font-size--sm);
}

.facts dt {
	color: var(--text-color--subtle);
}

.facts dd {
	margin: 0;
	min-width: 0;
	word-break: break-all;
}

.inlineList {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}

.authMethod {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
}

.authHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.group {
	display: flex;
	flex-direction: column;
}

.groupTitle {
	padding: var(--spacing--2xs) 0;
	border-bottom: var(--border);
}

.toolRow {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--md);
	padding: var(--spacing--xs) var(--spacing--xs);
	border-bottom: var(--border);
	border-left: var(--spacing--5xs) solid transparent;
}

.added {
	border-left-color: var(--border-color--success);
	background-color: var(--background--success);
}

.replaced {
	border-left-color: var(--border-color--warning);
	background-color: var(--background--warning);
}

.removedRow {
	align-items: center;
	border-left-color: var(--border-color--danger);
	background-color: var(--background--disabled);
	opacity: 0.7;
}

.toolMain {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.toolTitle {
	display: flex;
	flex-wrap: wrap;
	align-items: baseline;
	gap: var(--spacing--2xs);
}

.toolName {
	color: var(--text-color--subtle);
}

.request {
	color: var(--text-color--subtle);
}

.method {
	font-weight: var(--font-weight--medium);
	color: var(--text-color);
}

.toolBadges {
	display: flex;
	flex-shrink: 0;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--spacing--4xs);
	max-width: 50%;
}

.struck {
	text-decoration: line-through;
	color: var(--text-color--subtler);
}
</style>
