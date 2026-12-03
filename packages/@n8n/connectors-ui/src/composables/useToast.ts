import { ref } from 'vue';

import { t } from '@/i18n';

export interface Toast {
	id: number;
	theme: 'success' | 'danger' | 'info';
	title: string;
	message?: string;
}

const TOAST_DURATION_MS = 5000;

const toasts = ref<Toast[]>([]);
let nextId = 1;

function dismiss(toastId: number) {
	toasts.value = toasts.value.filter((toast) => toast.id !== toastId);
}

function show(toast: Omit<Toast, 'id'>) {
	const toastId = nextId++;
	toasts.value = [...toasts.value, { ...toast, id: toastId }];
	setTimeout(() => dismiss(toastId), TOAST_DURATION_MS);
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function useToast() {
	return {
		toasts,
		dismiss,
		showSuccess: (title: string, message?: string) => show({ theme: 'success', title, message }),
		showInfo: (title: string, message?: string) => show({ theme: 'info', title, message }),
		showError: (error: unknown, title = t('generic.error')) =>
			show({ theme: 'danger', title, message: errorMessage(error) }),
	};
}
