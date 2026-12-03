import type { CredentialsBody, UserDto } from '@n8n/connectors-manifest';
import { computed, ref } from 'vue';

import { authApi } from '@/api';

const user = ref<UserDto | null>(null);
const setupRequired = ref(false);
const loaded = ref(false);
let pending: Promise<void> | undefined;

async function loadStatus(force = false) {
	if (loaded.value && !force) return;
	pending ??= authApi
		.status()
		.then((status) => {
			user.value = status.user;
			setupRequired.value = status.setupRequired;
			loaded.value = true;
		})
		.finally(() => {
			pending = undefined;
		});
	await pending;
}

async function login(body: CredentialsBody) {
	user.value = await authApi.login(body);
	setupRequired.value = false;
}

async function setup(body: CredentialsBody) {
	user.value = await authApi.setup(body);
	setupRequired.value = false;
}

async function logout() {
	try {
		await authApi.logout();
	} finally {
		user.value = null;
	}
}

function clearSession() {
	user.value = null;
}

export function useAuth() {
	return {
		user,
		setupRequired,
		loaded,
		isOwner: computed(() => user.value?.role === 'owner'),
		loadStatus,
		login,
		setup,
		logout,
		clearSession,
	};
}
