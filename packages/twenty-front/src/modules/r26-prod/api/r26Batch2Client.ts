import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH2_ENDPOINTS = {
  'R26-F06': R26_ENDPOINTS['R26-F06'],
  'R26-F07': R26_ENDPOINTS['R26-F07'],
  'R26-F08': R26_ENDPOINTS['R26-F08'],
  'R26-F09': R26_ENDPOINTS['R26-F09'],
  'R26-F10': R26_ENDPOINTS['R26-F10'],
} as const;
export {
  R26ApiError as R26Batch2ApiError,
  createR26Record as createR26Batch2Record,
  deleteR26Record as deleteR26Batch2Record,
  fetchR26SseSnapshot as fetchR26Batch2SseSnapshot,
  listR26Records as listR26Batch2Records,
  toggleR26DegradedMode as toggleR26Batch2DegradedMode,
  updateR26Record as updateR26Batch2Record,
} from './r26Client';
