import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH12_ENDPOINTS = {
  'R26-F56': R26_ENDPOINTS['R26-F56'],
  'R26-F57': R26_ENDPOINTS['R26-F57'],
  'R26-F58': R26_ENDPOINTS['R26-F58'],
  'R26-F59': R26_ENDPOINTS['R26-F59'],
  'R26-F60': R26_ENDPOINTS['R26-F60'],
} as const;
export {
  R26ApiError as R26Batch12ApiError,
  createR26Record as createR26Batch12Record,
  deleteR26Record as deleteR26Batch12Record,
  fetchR26SseSnapshot as fetchR26Batch12SseSnapshot,
  listR26Records as listR26Batch12Records,
  toggleR26DegradedMode as toggleR26Batch12DegradedMode,
  updateR26Record as updateR26Batch12Record,
} from './r26Client';
