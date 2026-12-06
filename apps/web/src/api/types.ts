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
