import { ForbiddenError } from '@n8n/errors';

// Temporary release gate. Read from process.env because the docs export lists every @Env property.
export function isProjectEnvironmentsAvailable(): boolean {
	return process.env.N8N_PROMOTIONS_PROJECT_ENVIRONMENTS_ENABLED === 'true';
}

export function projectEnvironmentsUnavailableError(): ForbiddenError {
	return new ForbiddenError('Project environments are not available on this instance');
}

export function assertProjectEnvironmentsAvailable(): void {
	if (!isProjectEnvironmentsAvailable()) throw projectEnvironmentsUnavailableError();
}
