import { AddConnectorKindToMcpServerTools1796752006952 as BaseMigration } from '../common/1796752006952-AddConnectorKindToMcpServerTools';

/**
 * The tool call log references the tool table with `ON DELETE SET NULL`. Recreating the tool
 * table must not clear the tool of each logged call, so foreign keys are off.
 */
export class AddConnectorKindToMcpServerTools1796752006952 extends BaseMigration {
	withFKsDisabled = true as const;
}
