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
			if (!recorder.isRecording && steps.length === 0) {
				return {
					steps,
					note: 'Recording is off, so nothing was recorded. Call start_browser_recording first, then do the task.',
				};
			}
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

export function createStartBrowserRecordingTool(recorder: BrowserStepRecorder) {
	return new Tool(DOMAIN_TOOL_IDS.START_BROWSER_RECORDING)
		.description(
			'Start recording the browser steps of this task, so you can build them into a workflow. Call it before you do the task, and only when the user asked for a workflow or a repeatable task, or agreed to record it. Do not call it for an ordinary browser task. Steps you took before this call are not recorded.',
		)
		.input(z.object({}))
		.handler(async () => {
			recorder.start();
			return { recording: true };
		})
		.build();
}
