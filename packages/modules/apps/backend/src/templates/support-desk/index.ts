import type { AppTemplate } from '../app-template';
import { supportDeskFiles } from './files';
import { supportDeskManifest } from './manifest';
import { supportDeskWorkflows } from './workflows';

export const supportDesk: AppTemplate = {
	manifest: supportDeskManifest,
	workflows: supportDeskWorkflows,
	files: supportDeskFiles,
};
