import { CreateWorkflowExecution1778529600000 } from './1778529600000-CreateWorkflowExecution';
import { CreateWorkflowStepExecution1784890100000 } from './1784890100000-CreateWorkflowStepExecution';
import { CreateWorkflowSeededStep1791417600000 } from './1791417600000-CreateWorkflowSeededStep';
import { AddOutputSourcesToWorkflowStepExecution1794960000000 } from './1794960000000-AddOutputSourcesToWorkflowStepExecution';
import { AddFinishedAtIndexToWorkflowExecution1795046400000 } from './1795046400000-AddFinishedAtIndexToWorkflowExecution';
import { WidenStepStaleAfterIndex1795050000000 } from './1795050000000-WidenStepStaleAfterIndex';
import { AddErrorWorkflowColumnsToWorkflowExecution1795132800000 } from './1795132800000-AddErrorWorkflowColumnsToWorkflowExecution';
import { AddStepAttempt1795136400000 } from './1795136400000-AddStepAttempt';
import { AddStepKindsAndWorkflowStepRound1796083200000 } from './1796083200000-AddStepKindsAndWorkflowStepRound';
import { CreateWorkflowStepJournal1796688000000 } from './1796688000000-CreateWorkflowStepJournal';
import { AddDeadlineToWorkflowExecution1797465600000 } from './1797465600000-AddDeadlineToWorkflowExecution';

export const migrations = [
	CreateWorkflowExecution1778529600000,
	CreateWorkflowStepExecution1784890100000,
	CreateWorkflowSeededStep1791417600000,
	AddOutputSourcesToWorkflowStepExecution1794960000000,
	AddFinishedAtIndexToWorkflowExecution1795046400000,
	WidenStepStaleAfterIndex1795050000000,
	AddErrorWorkflowColumnsToWorkflowExecution1795132800000,
	AddStepAttempt1795136400000,
	AddStepKindsAndWorkflowStepRound1796083200000,
	CreateWorkflowStepJournal1796688000000,
	AddDeadlineToWorkflowExecution1797465600000,
];
