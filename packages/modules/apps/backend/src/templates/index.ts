import { approvalPortal } from './approval-portal';
import { validateAppTemplate, type AppTemplate } from './app-template';
import { clientIntake } from './client-intake';
import { employeeOnboarding } from './employee-onboarding';
import { itAccessRequest } from './it-access-request';
import { supportDesk } from './support-desk';

/** Every template that ships with n8n, in the order that the gallery shows them. Add a template here. */
export const APP_TEMPLATES: readonly AppTemplate[] = [
	approvalPortal,
	itAccessRequest,
	supportDesk,
	clientIntake,
	employeeOnboarding,
].map(validateAppTemplate);

export function findAppTemplate(id: string): AppTemplate | undefined {
	return APP_TEMPLATES.find((template) => template.manifest.id === id);
}
