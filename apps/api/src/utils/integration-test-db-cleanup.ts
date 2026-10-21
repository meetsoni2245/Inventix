import { deleteTestDatabaseAndSidecars } from './test-db-guard';

// The fixed cleanup helper resolves the guarded test database before deleting
// anything. Configuration errors must propagate so callers cannot silently
// continue toward SQLite startup.
export function deleteTestDbAndSidecars(): void {
  deleteTestDatabaseAndSidecars();
}
