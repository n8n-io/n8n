import type { AppTemplate } from '../app-template';
import { clientIntakeFiles } from './files';
import { clientIntakeManifest } from './manifest';
import { clientIntakeWorkflows } from './workflows';

export const clientIntake: AppTemplate = {
	manifest: clientIntakeManifest,
	workflows: clientIntakeWorkflows,
	files: clientIntakeFiles,
};
