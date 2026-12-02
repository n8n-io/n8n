import type { AppTemplate } from '../app-template';
import { employeeOnboardingFiles } from './files';
import { employeeOnboardingManifest } from './manifest';
import { employeeOnboardingWorkflows } from './workflows';

export const employeeOnboarding: AppTemplate = {
	manifest: employeeOnboardingManifest,
	workflows: employeeOnboardingWorkflows,
	files: employeeOnboardingFiles,
};
