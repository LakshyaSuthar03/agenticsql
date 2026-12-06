export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'analyst';
  tenantId: string;
  createdAt: string;
}

export interface AuthResult {
  user: User;
  token: string;
}

export type CellValue = string | number | boolean | null | CellValue[] | { [k: string]: CellValue };

export interface ChartSpec {
  type: 'bar' | 'line' | 'metric' | 'table';
  xAxis: string | null;
  yAxis: string | null;
  seriesKey: string | null;
}

export interface SchemaContext {
  schemaVersionId: string;
  schemaVersion: number;
  tables: { name: string; reason: 'semantic' | 'definition' | 'reference' | 'relationship'; score: number | null }[];
  glossaryTerms: string[];
  relationships: string[];
}

export interface QueryResult {
  queryId: string;
  databaseId: string;
  question: string;
  status: 'running' | 'completed' | 'failed';
  generatedSql: string | null;
  columns: string[];
  rows: CellValue[][];
  rowCount: number | null;
  truncated: boolean;
  explanation: string | null;
  chart: ChartSpec | null;
  executionTimeMs: number | null;
  totalTimeMs: number | null;
  promptVersion: string | null;
  model: string | null;
  tokenUsage: { inputTokens: number; outputTokens: number; totalTokens: number } | null;
  schemaContext: SchemaContext | null;
  error: { code: string; message: string } | null;
  createdAt: string;
  completedAt: string | null;
}

export interface HistoryItem {
  queryId: string;
  databaseId: string;
  question: string;
  status: QueryResult['status'];
  rowCount: number | null;
  errorCode: string | null;
  createdAt: string;
}

export interface AnalyticsDatabase {
  id: string;
  displayName: string;
}

export interface SchemaVersion {
  versionId: string;
  version: number;
  status: string;
  fingerprint: string;
  embeddingModel: string;
  documentCount: number;
  createdAt: string;
  activatedAt: string | null;
  syncTrigger: 'manual' | 'lazy' | 'ddl_event' | 'reconcile' | 'model_change' | string;
}

export interface SchemaColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  description: string | null;
  isPrimaryKey: boolean;
  references: string | null;
  allowedValues: string[];
}

export interface SchemaInfo {
  databaseId: string;
  active: SchemaVersion;
  tables: { name: string; description: string | null; columns: SchemaColumn[] }[];
  relationships: string[];
  glossaryTerms: string[];
  glossaryWarnings: string[];
  versions: SchemaVersion[];
}

export interface SchemaSyncResult {
  databaseId: string;
  status: 'created' | 'unchanged';
  version: SchemaVersion;
  durationMs: number;
}
