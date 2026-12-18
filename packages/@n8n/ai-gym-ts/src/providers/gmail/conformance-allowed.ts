import type { AllowedDifference } from '../../conformance/conformance';

/** Known differences from the golden file of the reference Gym, each with its reason. */
export const GMAIL_ALLOWED: AllowedDifference[] = [
	{
		calls: ['messages in INBOX'],
		path: /^body\.(resultSizeEstimate|nextPageToken)$/,
		reason: 'The reference Gym counts before the labelIds filter and gives an empty next page.',
	},
	{
		calls: ['get (full, HTML)'],
		path: /^body\.snippet$/,
		reason: 'The reference Gym escapes the HTML entities a second time (`&amp;amp;`), Gmail once.',
	},
	{
		calls: ['create a hidden label', 'labels (with user labels)'],
		path: /labelListVisibility$/,
		reason: 'The reference Gym ignores the visibility that the node sends. Gmail keeps it.',
	},
	{
		calls: ['add an unknown label'],
		reason: 'The reference Gym adds a label that does not exist. Gmail answers 400.',
	},
];
