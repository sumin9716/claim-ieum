/**
 * 관측성 (6차 A16): 구조화 로그 · 지표 · 시작할 때 설정 검사.
 *   log(event) · hashId(id) · setLogSink(fn) · requestLogOn() · newReqId() · reqIdOf(headers) · REQ_ID_HEADER
 *   metrics() · recordRequest(status, ms, reason?) · ocrQueue() · reviewCounts()
 *   startupCheck(env?) · assertStartup(env?)   — src/instrumentation.ts 가 서버가 뜰 때 부른다(합칠 때 잇는다)
 */
export { log, setLogSink, requestLogOn, newReqId, reqIdOf, REQ_ID_HEADER, type LogEvent, type LogLevel } from "./log";
export { hashId } from "./hash";
export { metrics, recordRequest, ocrQueue, reviewCounts, type Metrics, type ReviewCounts } from "./metrics";
export { startupCheck, assertStartup, type StartupReport } from "./startup";
