/**
 * SDK reference content for MCP workflow builder tools.
 *
 * The text comes from the Workflow SDK guide in `@n8n/workflow-sdk`.
 * Served both as an MCP resource and via the get_workflow_sdk_reference tool.
 */

import {
	WORKFLOW_SDK_GUIDE,
	WORKFLOW_SDK_GUIDE_SECTIONS,
	type WorkflowSdkGuideSection,
} from '@n8n/workflow-sdk/prompts/sdk-reference';

/**
 * Section keys of the reference before the guide was introduced.
 * A client may still send one, so each maps to the sections that now hold its content.
 */
const LEGACY_SECTIONS = {
	patterns: ['nodes', 'wiring', 'ai', 'rules'],
	patterns_detailed: ['nodes', 'wiring', 'ai', 'rules'],
	functions: ['wiring', 'parameters', 'ai'],
	import: ['wiring'],
	guidelines: ['nodes', 'parameters'],
	design: ['expressions', 'rules'],
} as const satisfies Record<string, readonly WorkflowSdkGuideSection[]>;

type LegacySdkReferenceSection = keyof typeof LEGACY_SECTIONS;

/**
 * Section keys for filtered SDK reference content
 */
export type SdkReferenceSection = WorkflowSdkGuideSection | LegacySdkReferenceSection | 'all';

export const SDK_REFERENCE_SECTIONS: SdkReferenceSection[] = [
	...(Object.keys(WORKFLOW_SDK_GUIDE_SECTIONS) as WorkflowSdkGuideSection[]),
	...(Object.keys(LEGACY_SECTIONS) as LegacySdkReferenceSection[]),
	'all',
];

function isGuideSection(section: string): section is WorkflowSdkGuideSection {
	return Object.hasOwn(WORKFLOW_SDK_GUIDE_SECTIONS, section);
}

function isLegacySection(section: string): section is LegacySdkReferenceSection {
	return Object.hasOwn(LEGACY_SECTIONS, section);
}

/**
 * Get the full SDK reference content or a filtered section.
 */
export function getSdkReferenceContent(section?: SdkReferenceSection): string {
	if (section && isGuideSection(section)) {
		return WORKFLOW_SDK_GUIDE_SECTIONS[section];
	}
	if (section && isLegacySection(section)) {
		return LEGACY_SECTIONS[section].map((key) => WORKFLOW_SDK_GUIDE_SECTIONS[key]).join('\n\n');
	}
	return WORKFLOW_SDK_GUIDE;
}
