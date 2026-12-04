/** 读取失败的两色警示图：三角体 38%，感叹号取满色，颜色跟随空态的安静线条。 */
export function FailureArt({ size = 48, className }: { size?: number; className?: string }) {
  return <svg className={'xj-failure-art' + (className ? ` ${className}` : '')} width={size} height={size}
    viewBox="0 0 24 24" role="presentation" focusable="false" aria-hidden="true">
    <path d="M5.31171 10.7615C8.23007 5.58716 9.68925 3 12 3C14.3107 3 15.7699 5.58716 18.6883 10.7615L19.0519 11.4063C21.4771 15.7061 22.6897 17.856 21.5937 19.428C20.4978 21 17.7864 21 12.3637 21H11.6363C6.21356 21 3.50217 21 2.40626 19.428C1.31034 17.856 2.52291 15.7061 4.94805 11.4063L5.31171 10.7615Z"
      fill="currentColor" opacity=".38" />
    <g fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M12 8V13" />
      <path d="M12 16H12.0001" />
    </g>
  </svg>
}
