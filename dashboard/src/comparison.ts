/** The result of a comparison. The worker saves it in this form (spec, section 9). */
export interface Comparison {
  structure: StructureChange[];
  tables: TableChanges[];
  skipped: { table: string; reason: string }[];
}

export interface StructureChange {
  table: string;
  /** null when the whole table exists on one side only. */
  column: string | null;
  change: 'added' | 'removed' | 'changed';
  /** The type on each side. Only for changed columns. */
  before?: string;
  after?: string;
}

export interface TableChanges {
  name: string;
  /** true when there are more differences than the saved ones. */
  truncated: boolean;
  rows: RowChange[];
}

export interface RowChange {
  key: Record<string, string>;
  change: 'changed' | 'only_before' | 'only_after';
  /** null is the database value NULL. A side is missing when the row is not there. */
  columns: Record<string, { before?: string | null; after?: string | null }>;
}
