import { Tool } from '@n8n/agents';
import { z } from 'zod';

import type { BrowserStepRecorder } from '../browser-recording/browser-step-recorder';
import { DOMAIN_TOOL_IDS } from './tool-ids';

export function createGetBrowserRecordingTool(recorder: BrowserStepRecorder) {
	return new Tool(DOMAIN_TOOL_IDS.GET_BROWSER_RECORDING)
		.description(
			"List the browser steps recorded in this conversation: each successful navigate, click, type, select and key press in the user's browser, in order, with an index. Use it to build a workflow from a browser task: copy each step's role, name and value exactly.",
		)
		.input(z.object({}))
		.handler(async () => {
			const steps = recorder.list();
			return {
				steps,
				...(steps.length === 0
					? {
							note: 'Nothing was recorded. Only browser actions in this conversation are recorded.',
						}
					: {}),
			};
		})
		.build();
}
