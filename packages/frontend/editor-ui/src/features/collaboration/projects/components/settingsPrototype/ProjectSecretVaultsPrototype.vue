<script lang="ts" setup>
/** Prototype: the vaults a project's credentials read from, with sample connections. */
import { ref } from 'vue';
import {
	N8nActionToggle,
	N8nBadge,
	N8nButton,
	N8nIcon,
	N8nSettingsRow,
	N8nSettingsRowGroup,
	N8nSettingsSection,
	N8nText,
} from '@n8n/design-system';
import AwsSecretsManager from '@/features/integrations/externalSecrets.ee/assets/images/aws-secrets-manager.svg';
import OnePassword from '@/features/integrations/externalSecrets.ee/assets/images/one-password.svg';
import hashicorp from '@/features/integrations/externalSecrets.ee/assets/images/hashicorp.webp';

type Vault = {
	id: string;
	name: string;
	provider: 'aws' | 'onePassword' | 'hashicorp';
	providerName: string;
	secrets: string[];
	/** Connected by an instance admin and shared with this project. */
	shared: boolean;
};

const vaults = ref<Vault[]>([
	{
		id: 'production',
		name: 'production',
		provider: 'aws',
		providerName: 'AWS Secrets Manager',
		secrets: ['stripe_api_key', 'hubspot_token', 'postgres_password', 'slack_bot_token'],
		shared: false,
	},
	{
		id: 'partners',
		name: 'partners',
		provider: 'onePassword',
		providerName: '1Password',
		secrets: ['acme_sftp_key', 'globex_api_key'],
		shared: false,
	},
	{
		id: 'shared',
		name: 'company',
		provider: 'hashicorp',
		providerName: 'HashiCorp Vault',
		secrets: ['smtp_password', 'openai_api_key', 'sentry_dsn'],
		shared: true,
	},
]);

const vaultActions = [
	{ label: 'Edit connection', value: 'edit' },
	{ label: 'Disconnect', value: 'disconnect' },
];

function onVaultAction(vault: Vault, action: string) {
	if (action === 'disconnect') {
		vaults.value = vaults.value.filter((candidate) => candidate.id !== vault.id);
	}
}

const secretsLabel = (count: number) => `${count} ${count === 1 ? 'secret' : 'secrets'}`;
</script>

<template>
	<N8nSettingsSection data-test-id="project-secret-vaults-prototype">
		<template #title>
			<div :class="$style.toolbar">
				<N8nText size="small" color="text-light">
					{{ vaults.length }} {{ vaults.length === 1 ? 'vault' : 'vaults' }} connected
				</N8nText>
				<N8nButton variant="outline" size="small">
					<template #icon><N8nIcon icon="plus" size="small" /></template>
					Connect vault
				</N8nButton>
			</div>
		</template>

		<N8nSettingsRowGroup v-if="vaults.length">
			<N8nSettingsRow
				v-for="vault in vaults"
				:key="vault.id"
				:title="vault.name"
				:description="`${vault.providerName} · ${secretsLabel(vault.secrets.length)}`"
				expandable
				expand-label="Secrets"
				collapse-label="Secrets"
				:data-test-id="`project-vault-${vault.id}`"
			>
				<template #visual>
					<span :class="$style.logo">
						<AwsSecretsManager v-if="vault.provider === 'aws'" />
						<OnePassword v-else-if="vault.provider === 'onePassword'" />
						<img v-else :src="hashicorp" :alt="vault.providerName" />
					</span>
				</template>
				<template #action>
					<div :class="$style.actions">
						<N8nBadge v-if="vault.shared" variant="subtle">Shared by instance</N8nBadge>
						<N8nActionToggle
							v-else
							:actions="vaultActions"
							:aria-label="`Actions for ${vault.name}`"
							@action="onVaultAction(vault, $event)"
						/>
					</div>
				</template>
				<template #expanded>
					<N8nSettingsRow layout="vertical" title="Use in credentials" :show-divider="false">
						<template #action>
							<ul :class="$style.secrets">
								<li v-for="secret in vault.secrets" :key="secret" :class="$style.secret">
									<code>{{ `\{\{ $secrets.${vault.name}.${secret} \}\}` }}</code>
								</li>
							</ul>
						</template>
					</N8nSettingsRow>
				</template>
			</N8nSettingsRow>
		</N8nSettingsRowGroup>

		<N8nText v-else color="text-light" tag="p">
			No vaults yet. Connect one to use its secrets in this project's credentials.
		</N8nText>
	</N8nSettingsSection>
</template>

<style lang="scss" module>
.toolbar {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.logo {
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);

	svg,
	img {
		width: var(--spacing--lg);
		height: var(--spacing--lg);
	}
}

.actions {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.secrets {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.secret code {
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}
</style>
