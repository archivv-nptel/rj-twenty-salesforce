import { R26_ENDPOINTS } from './r26Client';
export const R26_BATCH8_ENDPOINTS = {
  'R26-F36': R26_ENDPOINTS['R26-F36'],
  'R26-F37': R26_ENDPOINTS['R26-F37'],
  'R26-F38': R26_ENDPOINTS['R26-F38'],
  'R26-F39': R26_ENDPOINTS['R26-F39'],
  'R26-F40': R26_ENDPOINTS['R26-F40'],
} as const;
export {
  R26ApiError as R26Batch8ApiError,
  createR26Record as createR26Batch8Record,
  deleteR26Record as deleteR26Batch8Record,
  fetchR26SseSnapshot as fetchR26Batch8SseSnapshot,
  listR26Records as listR26Batch8Records,
  toggleR26DegradedMode as toggleR26Batch8DegradedMode,
  updateR26Record as updateR26Batch8Record,
} from './r26Client';
