<script setup lang="ts">
import type { CatalogDto } from '@n8n/connectors-manifest';
import { N8nBadge, N8nCallout, N8nHeading, N8nLoading, N8nText } from '@n8n/design-system';
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';

import EmptyMessage from '@/components/EmptyMessage.vue';
import IntegrationIcon from '@/components/IntegrationIcon.vue';
import PageHeader from '@/components/PageHeader.vue';
import ProvenanceBadge from '@/components/ProvenanceBadge.vue';
import SectionCard from '@/components/SectionCard.vue';
import { useCatalog } from '@/composables/useCatalog';
import { useToast } from '@/composables/useToast';
import { t } from '@/i18n';

const router = useRouter();
const { getCatalog } = useCatalog();
const { showError } = useToast();

const catalog = ref<CatalogDto | null>(null);
const loading = ref(true);

onMounted(async () => {
	try {
		catalog.value = await getCatalog(true);
	} catch (error) {
		showError(error, t('catalog.error.load'));
	} finally {
		loading.value = false;
	}
});

function open(slug: string) {
	void router.push({ name: 'integration', params: { slug } });
}
</script>

<template>
	<div>
		<PageHeader :title="t('catalog.title')" :description="t('catalog.description')" />

		<N8nLoading v-if="loading" :rows="4" />
		<template v-else-if="catalog">
			<EmptyMessage v-if="catalog.integrations.length === 0" :message="t('catalog.empty')" />
			<div v-else :class="$style.grid">
				<button
					v-for="integration in catalog.integrations"
					:key="integration.slug"
					type="button"
					:class="$style.card"
					:data-test-id="`catalog-item-${integration.slug}`"
					@click="open(integration.slug)"
				>
					<div :class="$style.cardHeader">
						<IntegrationIcon :icon-url="integration.iconUrl" :title="integration.title" />
						<div :class="$style.cardTitle">
							<N8nText bold size="large">{{ integration.title }}</N8nText>
							<N8nText size="small" color="text-light">
								{{ t('catalog.version', { version: integration.version }) }}
							</N8nText>
						</div>
					</div>
					<N8nText size="small" color="text-base" :class="$style.description">
						{{ integration.description }}
					</N8nText>
					<div :class="$style.badges">
						<ProvenanceBadge kind="source" :by="integration.source" size="xsmall" />
						<ProvenanceBadge
							v-for="patch in integration.patchedBy"
							:key="patch.endpointId"
							kind="patched"
							:by="patch"
							size="xsmall"
						/>
					</div>
					<div :class="$style.badges">
						<N8nBadge variant="subtle" size="xsmall">
							{{ t('catalog.actionCount', { count: integration.actionCount }) }}
						</N8nBadge>
						<N8nBadge v-if="integration.hasMcp" variant="subtle" size="xsmall">
							{{ t('catalog.hasMcp') }}
						</N8nBadge>
						<N8nBadge v-if="integration.hasProxy" variant="subtle" size="xsmall">
							{{ t('catalog.hasProxy') }}
						</N8nBadge>
					</div>
				</button>
			</div>

			<div v-if="catalog.hidden.length || catalog.errors.length" :class="$style.extra">
				<SectionCard
					v-if="catalog.hidden.length"
					:title="t('catalog.hidden.title')"
					:description="t('catalog.hidden.description')"
					data-test-id="catalog-hidden"
				>
					<div v-for="item in catalog.hidden" :key="item.slug" :class="$style.hiddenRow">
						<N8nText bold :class="$style.muted">{{ item.slug }}</N8nText>
						<ProvenanceBadge kind="hidden" :by="item.by" />
					</div>
				</SectionCard>
				<SectionCard
					v-if="catalog.errors.length"
					:title="t('catalog.errors.title')"
					:description="t('catalog.errors.description')"
					data-test-id="catalog-errors"
				>
					<N8nCallout
						v-for="(mergeError, index) in catalog.errors"
						:key="`${mergeError.endpointId}-${mergeError.slug}-${index}`"
						theme="danger"
					>
						<N8nHeading tag="span" size="small" bold>
							{{
								t('catalog.errors.item', {
									slug: mergeError.slug,
									endpoint: mergeError.endpointName,
								})
							}}
						</N8nHeading>
						{{ mergeError.message }}
					</N8nCallout>
				</SectionCard>
			</div>
		</template>
	</div>
</template>

<style module>
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
	gap: var(--spacing--sm);
}

/* A native button keeps the whole card keyboard-accessible. */
.card {
	display: flex;
	flex-direction: column;
	align-items: stretch;
	gap: var(--spacing--xs);
	padding: var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
	font: inherit;
	color: inherit;
	text-align: left;
	cursor: pointer;
}

.card:hover {
	border-color: var(--border-color--strong);
	box-shadow: var(--shadow--card-hover);
}

.cardHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.cardTitle {
	display: flex;
	flex-direction: column;
}

.description {
	flex-grow: 1;
}

.badges {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}

.extra {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	margin-top: var(--spacing--xl);
}

.hiddenRow {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.muted {
	color: var(--text-color--subtler);
	text-decoration: line-through;
}
</style>
