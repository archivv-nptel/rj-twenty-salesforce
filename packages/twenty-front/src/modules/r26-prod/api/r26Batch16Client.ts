import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH16_ENDPOINTS = {
  'R26-F76': R26_ENDPOINTS['R26-F76'],
  'R26-F77': R26_ENDPOINTS['R26-F77'],
  'R26-F78': R26_ENDPOINTS['R26-F78'],
  'R26-F79': R26_ENDPOINTS['R26-F79'],
  'R26-F80': R26_ENDPOINTS['R26-F80'],
} as const;
export {
  R26ApiError as R26Batch16ApiError,
  createR26Record as createR26Batch16Record,
  deleteR26Record as deleteR26Batch16Record,
  fetchR26SseSnapshot as fetchR26Batch16SseSnapshot,
  listR26Records as listR26Batch16Records,
  toggleR26DegradedMode as toggleR26Batch16DegradedMode,
  updateR26Record as updateR26Batch16Record,
} from './r26Client';
