import type { AppTemplate } from '../app-template';
import { itAccessRequestFiles } from './files';
import { itAccessRequestManifest } from './manifest';
import { itAccessRequestWorkflows } from './workflows';

export const itAccessRequest: AppTemplate = {
	manifest: itAccessRequestManifest,
	workflows: itAccessRequestWorkflows,
	files: itAccessRequestFiles,
};
