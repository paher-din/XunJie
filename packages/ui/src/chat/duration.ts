/** 执行时长口径：分 + 两位秒（3m 12s）；不到一分钟只写秒（15s），不出现「0m」。不足一秒按 1s 计。 */
export function formatDuration(ms: number) {
  const total = Math.max(1, Math.round(Math.max(0, ms) / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`
}
