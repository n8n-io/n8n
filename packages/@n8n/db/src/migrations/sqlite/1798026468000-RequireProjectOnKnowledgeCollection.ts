import { RequireProjectOnKnowledgeCollection1798026468000 as BaseMigration } from '../common/1798026468000-RequireProjectOnKnowledgeCollection';

/**
 * On SQLite, the changes to the check and to `projectId` recreate the
 * `knowledge_collection` table. Four tables refer to it with ON DELETE CASCADE,
 * so the DROP of the recreate would delete their rows. Disable foreign keys so
 * the drop stays local to `knowledge_collection`.
 */
export class RequireProjectOnKnowledgeCollection1798026468000 extends BaseMigration {
	withFKsDisabled = true as const;
}
