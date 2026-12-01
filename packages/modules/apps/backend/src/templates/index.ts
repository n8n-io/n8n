import { approvalPortal } from './approval-portal';
import { validateAppTemplate, type AppTemplate } from './app-template';

/** Every template that ships with n8n. Add a template here. */
export const APP_TEMPLATES: readonly AppTemplate[] = [approvalPortal].map(validateAppTemplate);

export function findAppTemplate(id: string): AppTemplate | undefined {
	return APP_TEMPLATES.find((template) => template.manifest.id === id);
}
