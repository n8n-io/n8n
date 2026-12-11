import { declareCapability } from '../declareCapability';
import type { SkillPicker } from '../types/capability';

/**
 * The "Add skill" modal of the agent builder, for a target that is not an agent. The modal
 * creates skills and shows the recommended skills, and these live in the shell.
 *
 * Provided by the shell in `capabilities.manifest.ts`.
 */
export const skillPicker = declareCapability<SkillPicker>('skill-picker');
