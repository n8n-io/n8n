<script lang="ts" setup>
import { computed } from 'vue';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	N8nBadge,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nText,
} from '@n8n/design-system';

import type { TrustedSource, TrustedSourceMetadataDocument } from './trusted-sources.types';

const props = defineProps<{ source: TrustedSource }>();
const emit = defineEmits<{ close: [] }>();

const i18n = useI18n();
const rootStore = useRootStore();

type Row = { label: string; value: string | undefined };

const dash = '—';

const formatDate = (value: string | null | undefined) =>
	value ? new Date(value).toLocaleString(rootStore.defaultLocale) : dash;

const endpointDocuments = computed(() =>
	(props.source.metadata?.documents ?? []).filter(
		(document): document is Extract<TrustedSourceMetadataDocument, { document: unknown }> =>
			document.kind !== 'jwks',
	),
);

const jwksDocument = computed(() =>
	props.source.metadata?.documents.find(
		(document): document is Extract<TrustedSourceMetadataDocument, { kind: 'jwks' }> =>
			document.kind === 'jwks',
	),
);

const documentKindLabel = (kind: TrustedSourceMetadataDocument['kind']) =>
	kind === 'openid-configuration'
		? i18n.baseText('settings.trustedSources.discovered.openid')
		: i18n.baseText('settings.trustedSources.discovered.oauth2');

const discoveredRows = (document: { document: Record<string, string | undefined> }): Row[] => [
	{ label: 'issuer', value: document.document.issuer },
	{ label: 'jwks_uri', value: document.document.jwks_uri },
	{ label: 'authorization_endpoint', value: document.document.authorization_endpoint },
	{ label: 'token_endpoint', value: document.document.token_endpoint },
];
</script>

<template>
	<N8nDialog
		open
		size="large"
		:header="i18n.baseText('settings.trustedSources.discovered.title')"
		data-test-id="trusted-source-discovery-dialog"
		@update:open="!$event && emit('close')"
	>
		<N8nDialogBody>
			<div :class="$style.body" data-test-id="trusted-source-discovery">
				<dl :class="$style.rows">
					<dt :class="$style.rowLabel">
						<N8nText size="small" color="text-light">
							{{ i18n.baseText('settings.trustedSources.firstAuthenticated') }}
						</N8nText>
					</dt>
					<dd :class="$style.rowValue">
						<N8nText size="small" color="text-dark">
							{{ formatDate(source.firstAuthenticatedAt) }}
						</N8nText>
					</dd>
				</dl>

				<N8nText
					v-if="!source.metadata && source.type === 'oauth2'"
					size="small"
					color="text-light"
				>
					{{ i18n.baseText('settings.trustedSources.discovered.none') }}
				</N8nText>
				<N8nText v-else-if="source.type === 'saml'" size="small" color="text-light">
					{{ i18n.baseText('settings.trustedSources.discovered.saml') }}
				</N8nText>

				<div
					v-for="document in endpointDocuments"
					:key="document.kind"
					:class="$style.card"
					data-test-id="trusted-source-metadata-document"
				>
					<div :class="$style.cardHeader">
						<N8nText bold size="small" color="text-dark">
							{{ documentKindLabel(document.kind) }}
						</N8nText>
						<N8nText size="xsmall" color="text-light">
							{{ i18n.baseText('settings.trustedSources.discovered.fetchedAt') }}
							{{ formatDate(document.fetchedAt) }}
						</N8nText>
					</div>
					<dl :class="$style.rows">
						<template v-for="row in discoveredRows(document)" :key="row.label">
							<dt :class="$style.rowLabel">
								<N8nText size="small" color="text-light" :class="$style.code">{{
									row.label
								}}</N8nText>
							</dt>
							<dd :class="$style.rowValue">
								<N8nText size="small" color="text-dark">{{ row.value ?? dash }}</N8nText>
							</dd>
						</template>
					</dl>
				</div>

				<div v-if="jwksDocument" :class="$style.card" data-test-id="trusted-source-jwks">
					<div :class="$style.cardHeader">
						<N8nText bold size="small" color="text-dark">
							{{ i18n.baseText('settings.trustedSources.discovered.jwks') }}
						</N8nText>
						<N8nText size="xsmall" color="text-light">
							{{ i18n.baseText('settings.trustedSources.discovered.fetchedAt') }}
							{{ formatDate(jwksDocument.fetchedAt) }}
						</N8nText>
					</div>
					<dl :class="$style.rows">
						<dt :class="$style.rowLabel">
							<N8nText size="small" color="text-light">
								{{ i18n.baseText('settings.trustedSources.discovered.jwksUrl') }}
							</N8nText>
						</dt>
						<dd :class="$style.rowValue">
							<N8nText size="small" color="text-dark">{{ jwksDocument.url }}</N8nText>
						</dd>
						<dt :class="$style.rowLabel">
							<N8nText size="small" color="text-light">
								{{ i18n.baseText('settings.trustedSources.discovered.keyCount') }}
							</N8nText>
						</dt>
						<dd :class="$style.rowValue">
							<N8nText size="small" color="text-dark">{{ jwksDocument.keys.length }}</N8nText>
						</dd>
						<dt :class="$style.rowLabel">
							<N8nText size="small" color="text-light">
								{{ i18n.baseText('settings.trustedSources.discovered.kids') }}
							</N8nText>
						</dt>
						<dd :class="$style.rowValue">
							<div :class="$style.kids">
								<N8nBadge
									v-for="(key, index) in jwksDocument.keys"
									:key="key.kid ?? index"
									variant="outline"
								>
									{{ key.kid ?? key.kty }}
								</N8nBadge>
								<N8nText v-if="jwksDocument.keys.length === 0" size="small" color="text-light">
									{{ dash }}
								</N8nText>
							</div>
						</dd>
					</dl>
				</div>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				data-test-id="trusted-source-discovery-close"
				@click="emit('close')"
			>
				{{ i18n.baseText('generic.close') }}
			</N8nButton>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
}

.cardHeader {
	display: flex;
	justify-content: space-between;
	align-items: baseline;
	gap: var(--spacing--xs);
}

.rows {
	display: grid;
	grid-template-columns: minmax(10rem, max-content) 1fr;
	gap: var(--spacing--3xs) var(--spacing--md);
	margin: 0;
}

.rowLabel,
.rowValue {
	margin: 0;
	min-width: 0;
	overflow-wrap: anywhere;
}

.code {
	font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.kids {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--4xs);
}
</style>
