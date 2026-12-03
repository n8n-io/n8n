<script setup lang="ts">
import type { IconName } from '@n8n/design-system';
import { N8nBadge, N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { RouterLink, useRouter } from 'vue-router';

import { useAuth } from '@/composables/useAuth';
import { useToast } from '@/composables/useToast';
import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';

const auth = useAuth();
const router = useRouter();
const { showError } = useToast();

const navItems: Array<{ to: string; label: MessageKey; icon: IconName; testId: string }> = [
	{ to: '/agent', label: 'nav.agent', icon: 'bot', testId: 'nav-agent' },
	{ to: '/catalog', label: 'nav.catalog', icon: 'layers', testId: 'nav-catalog' },
	{ to: '/connections', label: 'nav.connections', icon: 'key-round', testId: 'nav-connections' },
	{ to: '/activity', label: 'nav.activity', icon: 'history', testId: 'nav-activity' },
	{ to: '/n8n-instances', label: 'nav.instances', icon: 'server', testId: 'nav-instances' },
	{ to: '/registries', label: 'nav.registries', icon: 'database', testId: 'nav-registries' },
];

async function signOut() {
	try {
		await auth.logout();
		await router.push({ name: 'signin' });
	} catch (error) {
		showError(error);
	}
}
</script>

<template>
	<div :class="$style.shell">
		<aside :class="$style.sidebar">
			<div :class="$style.brand">
				<N8nIcon icon="plug" size="large" color="primary" />
				<N8nText bold size="large">{{ t('app.name') }}</N8nText>
			</div>
			<nav :class="$style.nav">
				<RouterLink
					v-for="item in navItems"
					:key="item.to"
					:to="item.to"
					:class="$style.navItem"
					:active-class="$style.active"
					:data-test-id="item.testId"
				>
					<N8nIcon :icon="item.icon" />
					<span>{{ t(item.label) }}</span>
				</RouterLink>
			</nav>
			<div v-if="auth.user.value" :class="$style.account">
				<div :class="$style.accountInfo">
					<N8nText size="small" bold :class="$style.email" data-test-id="user-email">
						{{ auth.user.value.email }}
					</N8nText>
					<N8nBadge variant="subtle" size="xsmall">
						{{ auth.isOwner.value ? t('role.owner') : t('role.member') }}
					</N8nBadge>
				</div>
				<N8nButton variant="ghost" size="small" data-test-id="sign-out" @click="signOut">
					<N8nIcon icon="log-out" size="small" />
					{{ t('auth.signOut') }}
				</N8nButton>
			</div>
		</aside>
		<main :class="$style.main">
			<div :class="$style.content">
				<slot />
			</div>
		</main>
	</div>
</template>

<style module>
.shell {
	display: flex;
	height: 100%;
}

.sidebar {
	display: flex;
	flex-direction: column;
	flex-shrink: 0;
	width: var(--spacing--5xl);
	min-width: 220px;
	padding: var(--spacing--sm);
	gap: var(--spacing--lg);
	background-color: var(--background--surface);
	border-right: var(--border);
}

.brand {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--2xs);
}

.nav {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	flex-grow: 1;
}

.navItem {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	padding: var(--spacing--2xs) var(--spacing--xs);
	border-radius: var(--radius);
	color: var(--text-color--subtle);
	font-size: var(--font-size--sm);
	text-decoration: none;
}

.navItem:hover {
	background-color: var(--background--hover);
	color: var(--text-color);
}

.active {
	background-color: var(--background--active);
	color: var(--text-color);
	font-weight: var(--font-weight--medium);
}

.account {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--sm);
	border-top: var(--border);
}

.accountInfo {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	max-width: 100%;
	padding: 0 var(--spacing--2xs);
}

.email {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.main {
	flex-grow: 1;
	overflow: auto;
}

.content {
	max-width: 1200px;
	margin: 0 auto;
	padding: var(--spacing--xl) var(--spacing--2xl);
}
</style>
