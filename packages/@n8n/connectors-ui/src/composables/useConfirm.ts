import { ref } from 'vue';

export interface ConfirmRequest {
	title: string;
	message: string;
	confirmLabel: string;
}

const current = ref<(ConfirmRequest & { resolve: (value: boolean) => void }) | null>(null);

async function confirm(request: ConfirmRequest): Promise<boolean> {
	current.value?.resolve(false);
	return await new Promise((resolve) => {
		current.value = { ...request, resolve };
	});
}

function settle(value: boolean) {
	current.value?.resolve(value);
	current.value = null;
}

export function useConfirm() {
	return { current, confirm, settle };
}
