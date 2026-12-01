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
