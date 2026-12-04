function excerpt(text: string, limit: number) {
  return Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, limit).join('')
}

function dependsOnPriorTurn(question: string) {
  const text = question.replace(/\s+/gu, '')
  if (/刚才|上一步|上一条|接着|上面那|前面那|照之前|照旧/u.test(text)) return true
  if (text.length > 27) return false
  return /这个|那个|这边|那边|这儿|这里|那儿|那里|这一|那一|这俩|那俩|这块|这格|这栏|这行|这列|这空|这题|这步|那块|那格|那栏|那行|那列|那空|那题|那步|剩下|余下|继续|同上|刚那|刚刚|下一步|接下来|然后呢|接着呢|这样|那样|它|卡住|卡在|所以呢|往下|刚说的|我这|是这|是那/u.test(text)
    || /^(?:那|这|所以|我|我还|能|能不能|可以|到底|还|要|又|你|帮我|嗯|呃|额)*(?:咋|怎么|为啥|为什么|填啥|写啥|选啥|选哪|填哪|看哪|先看|先填|先写|从哪|弄哪|用哪|选谁|报哪个|要填|算几|是多少|行不行|对不对|能过|看下|看看|再说|再讲|说下|说说|怎么办)/u.test(text)
}

export function workspaceRoutingText(question: string, taskTitle: string, referenceNames: readonly string[], previousQuestion?: string) {
  const task = excerpt(taskTitle, 52)
  const names = [...new Set(referenceNames.map(name => excerpt(name, 40)).filter(Boolean))].slice(0, 2)
  const available = [task && '活动：' + task, names.length && '本次引用：' + names.join('、'),
    previousQuestion && '上次学生说：' + excerpt(previousQuestion, 72)].filter(Boolean).join('。')
  return { question, available, routingContext: dependsOnPriorTurn(question) ? available : '' }
}
