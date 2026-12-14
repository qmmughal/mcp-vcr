import type { Readable, Writable } from 'node:stream';

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown> | unknown[];
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown> | unknown[];
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}

export interface JsonRpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccessResponse | JsonRpcErrorResponse;

export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcResponse;

export const RECORDABLE_MCP_METHODS = [
  'initialize',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/read',
  'prompts/list',
  'prompts/get',
  'resources/templates/list',
] as const;

export type RecordableMcpMethod = (typeof RECORDABLE_MCP_METHODS)[number];

export interface CassetteInteraction {
  method: string;
  request: JsonRpcRequest;
  response: JsonRpcResponse;
  durationMs?: number;
}

export interface CassetteMeta {
  recordedAt: string;
  command?: string;
  redactKeys?: string[];
  strict?: boolean;
}

export interface Cassette {
  version: 1;
  meta: CassetteMeta;
  interactions: CassetteInteraction[];
}

export type MatchMode = 'strict' | 'fuzzy';

export type DiffKind =
  | 'missing_key'
  | 'extra_key'
  | 'type_mismatch'
  | 'value_mismatch'
  | 'array_length';

export interface DiffEntry {
  path: string;
  kind: DiffKind;
  expected?: unknown;
  actual?: unknown;
}

export interface VerifyInteractionResult {
  index: number;
  method: string;
  label: string;
  passed: boolean;
  diffs: DiffEntry[];
  error?: string;
}

export interface VerifyResult {
  total: number;
  passed: number;
  drifted: number;
  updated?: number;
  exitCode: 0 | 1;
  results: VerifyInteractionResult[];
}

export interface ChaosErrorRule {
  target: string;
  code: number;
  message: string;
}

export interface ChaosTimeoutRule {
  target: string;
  delayMs: number;
}

export interface ChaosOptions {
  failRate?: number;
  seed?: number;
  jitterMs?: number;
  injectErrors?: ChaosErrorRule[];
  timeoutTools?: ChaosTimeoutRule[];
}

export type ReportFormat = 'text' | 'markdown' | 'junit' | 'json' | 'html';

export interface InteractionProfile {
  index: number;
  method: string;
  label: string;
  requestBytes: number;
  responseBytes: number;
  estimatedTokens: number;
  durationMs?: number;
  overBudget: boolean;
}

export interface InspectResult {
  totalInteractions: number;
  methodCounts: Record<string, number>;
  toolCallCounts: Record<string, number>;
  totalBytes: number;
  totalEstimatedTokens: number;
  toolsListTokens: number;
  redactedPlaceholderCount: number;
  tokenBudget: number;
  bloatWarnings: InteractionProfile[];
  latencyStats?: {
    count: number;
    minMs: number;
    avgMs: number;
    p95Ms: number;
    maxMs: number;
  };
  interactions: InteractionProfile[];
}

export interface AuditFinding {
  interactionIndex: number;
  method: string;
  label: string;
  path: string;
  kind: string;
}

export interface AuditResult {
  clean: boolean;
  totalFindings: number;
  findings: AuditFinding[];
}

export interface SchemaIssue {
  interactionIndex: number;
  method: string;
  label: string;
  severity: 'error' | 'warning';
  path: string;
  message: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  totalInteractions: number;
  errorCount: number;
  warningCount: number;
  issues: SchemaIssue[];
}

export interface RecordOptions {
  cassettePath: string;
  command: string;
  args?: string[];
  redactKeys?: string[];
  strict?: boolean;
  input?: Readable;
  output?: Writable;
  registerSignalHandlers?: boolean;
}

export interface RecordResult {
  cassettePath: string;
  recordedCount: number;
  exitCode: number;
}

export interface ReplayOptions {
  cassettePath?: string;
  cassette?: Cassette;
  mode?: MatchMode;
  latencyMs?: number;
  failOnMiss?: boolean;
  chaos?: ChaosOptions;
  input?: Readable;
  output?: Writable;
}

export interface ReplayResult {
  totalRequests: number;
  matchedRequests: number;
  missedRequests: number;
  exitCode: 0 | 1;
}

export interface VerifyOptions {
  cassettePath?: string;
  cassette?: Cassette;
  command?: string;
  args?: string[];
  targetUrl?: string;
  ignoreFields?: string[];
  timeoutMs?: number;
  update?: boolean;
  format?: ReportFormat;
  reportFile?: string;
  validateSchema?: boolean;
  githubSummary?: boolean;
  output?: Writable;
}

export interface HttpRecordOptions {
  cassettePath: string;
  targetUrl: string;
  port?: number;
  redactKeys?: string[];
  strict?: boolean;
  registerSignalHandlers?: boolean;
}

export interface HttpReplayOptions {
  cassettePath?: string;
  cassette?: Cassette;
  port?: number;
  mode?: MatchMode;
  latencyMs?: number;
  failOnMiss?: boolean;
  sse?: boolean;
  chaos?: ChaosOptions;
}

export interface DiffOptions {
  leftPath?: string;
  rightPath?: string;
  left?: Cassette;
  right?: Cassette;
  ignoreFields?: string[];
  format?: ReportFormat;
  reportFile?: string;
  githubSummary?: boolean;
  output?: Writable;
}
