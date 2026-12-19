import { migrationActions } from './migration';
import { modelUsageActions } from './model-usage';
import { workerActions } from './workers';
import type { Operation } from '../../operation';

export function operationalActions(): Operation[] {
	return [...modelUsageActions(), ...workerActions(), ...migrationActions()];
}
