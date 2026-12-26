import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH14_ENDPOINTS = {
  'R26-F66': R26_ENDPOINTS['R26-F66'],
  'R26-F67': R26_ENDPOINTS['R26-F67'],
  'R26-F68': R26_ENDPOINTS['R26-F68'],
  'R26-F69': R26_ENDPOINTS['R26-F69'],
  'R26-F70': R26_ENDPOINTS['R26-F70'],
} as const;
export {
  R26ApiError as R26Batch14ApiError,
  createR26Record as createR26Batch14Record,
  deleteR26Record as deleteR26Batch14Record,
  fetchR26SseSnapshot as fetchR26Batch14SseSnapshot,
  listR26Records as listR26Batch14Records,
  toggleR26DegradedMode as toggleR26Batch14DegradedMode,
  updateR26Record as updateR26Batch14Record,
} from './r26Client';
