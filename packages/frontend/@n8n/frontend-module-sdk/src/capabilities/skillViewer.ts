import { declareCapability } from '../declareCapability';
import type { SkillViewer } from '../types/capability';

/**
 * The skill editor of the shell, for a module that lists skills, such as custom MCP servers.
 *
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const skillViewer = declareCapability<SkillViewer>('skill-viewer');
