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
  exitCode: 0 | 1;
  results: VerifyInteractionResult[];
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
  command: string;
  args?: string[];
  ignoreFields?: string[];
  timeoutMs?: number;
  output?: Writable;
}
