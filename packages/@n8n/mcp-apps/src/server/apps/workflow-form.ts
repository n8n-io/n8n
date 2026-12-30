import type { McpUiResourceMeta } from '@modelcontextprotocol/ext-apps';

import { RESOURCE_MIME_TYPE, WORKFLOW_FORM_APP_URI } from '../constants';
import { loadAppHtml } from '../resource-loader';
import type { McpAppResourceServer } from './workflow-preview';

/**
 * The form needs nothing outside the host: it renders from the tool result and
 * submits through the host's tool call bridge, so it asks for no extra domains.
 */
const WORKFLOW_FORM_UI_META: McpUiResourceMeta = {
	csp: { resourceDomains: [], connectDomains: [] },
	prefersBorder: false,
};

/**
 * Registers the standard form app that Form Trigger workflows open in. The same
 * HTML serves every workflow: the fields arrive in the tool result.
 */
export function registerWorkflowFormApp(server: McpAppResourceServer): void {
	server.registerResource(
		'workflow-form',
		WORKFLOW_FORM_APP_URI,
		{
			description: 'Form for running a workflow that starts with a Form Trigger',
			mimeType: RESOURCE_MIME_TYPE,
			_meta: { ui: WORKFLOW_FORM_UI_META },
		},
		async () => ({
			contents: [
				{
					uri: WORKFLOW_FORM_APP_URI,
					mimeType: RESOURCE_MIME_TYPE,
					text: await loadAppHtml('workflow-form.html'),
					_meta: { ui: WORKFLOW_FORM_UI_META },
				},
			],
		}),
	);
}
