// The module's public entry for consumers. The shell imports the descriptor from
// `./model-usage.module` instead. Export here anything else the shell (or a test) needs:
// deep paths into `src/` are not part of the contract.
export { ModelUsageModule } from './model-usage.module';
export { useModelUsageStore } from './model-usage.store';
