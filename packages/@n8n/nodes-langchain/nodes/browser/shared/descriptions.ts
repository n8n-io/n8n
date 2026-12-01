import type { INodeProperties } from 'n8n-workflow';

/** Shows whether the user's browser is connected, with a connect action when it is not. */
export const connectBrowserCallout: INodeProperties = {
	// A callout is a sentence, not a field label
	// eslint-disable-next-line n8n-nodes-base/node-param-display-name-miscased
	displayName:
		'The steps run in your Chrome, through the n8n Browser Use extension. Run this workflow manually.',
	name: 'connectBrowserCallout',
	type: 'callout',
	typeOptions: {
		calloutAction: { type: 'connectBrowser', label: 'Connect browser', icon: 'globe' },
	},
	default: '',
};

/** Opens the Assistant to record a browser task into this workflow. For the Start Session step. */
export const recordBrowserStepsCallout: INodeProperties = {
	// A callout is a sentence, not a field label
	// eslint-disable-next-line n8n-nodes-base/node-param-display-name-miscased
	displayName:
		'Ask the n8n Assistant to do a task in your browser and build the steps into this workflow.',
	name: 'recordBrowserStepsCallout',
	type: 'callout',
	typeOptions: {
		calloutAction: {
			type: 'recordBrowserSteps',
			label: 'Record steps with the Assistant',
			icon: 'circle-dot',
		},
	},
	default: '',
	displayOptions: { show: { operation: ['startSession'] } },
};
