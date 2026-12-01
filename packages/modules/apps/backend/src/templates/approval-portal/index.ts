import { approvalPortalFiles } from './files';
import { approvalPortalManifest } from './manifest';
import decideRequest from './workflows/decide-request.json';
import submitRequest from './workflows/submit-request.json';
import type { AppTemplate } from '../app-template';

export const approvalPortal: AppTemplate = {
	manifest: approvalPortalManifest,
	workflows: { submitRequest, decideRequest },
	files: approvalPortalFiles,
};
