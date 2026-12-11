/**
 * Detailed workflow patterns variant (adds fixture `output` example for sandbox/verification runs).
 */
import { WORKFLOW_SDK_PATTERNS } from './workflow-patterns';

export const WORKFLOW_PATTERNS_DETAILED = `${WORKFLOW_SDK_PATTERNS}

<fixture_outputs>
When verification needs mock data on a trigger or live API node, pass \`output\` in \`opts\` (raw \`$json\` items, never \`[{ json: ... }]\`):
\`\`\`ts
n('httpRequest@4.3', 'Fetch', { method: 'GET', url: '...' }, { output: [{ id: 1, title: 'Item 1' }, { id: 2, title: 'Item 2' }] })
\`\`\`
</fixture_outputs>`;
