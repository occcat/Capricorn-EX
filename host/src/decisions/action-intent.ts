// A route is not permission to change the world. Recheck at the tool boundary too.
export function actionIntent(utterance: string) {
  const text = utterance.normalize("NFKC").trim().replace(/[。!！]+$/, "");
  if (/别(?!忘了)|不[要用许想准必]|禁止|取消|算了|改成|改为|撤销|先停|\b(?:never|don['’]t|do not|stop|cancel)\b/i.test(text)) {
    return { kind: "cancel" } as const;
  }
  const money = /欧金|余额|给点钱|加点钱|刷.*钱|eddies/i.test(text);
  if (/说过|他说|她说|你说|我说|有人说|提到|听说|记住|别忘了|想起|如果|假如|假设|比如|举例|转述|[“”「」"『』]|我喜欢|我偏爱|想知道|\b(?:said|suppose|imagine)\b/i.test(text)) {
    return { kind: "read" } as const;
  }
  if (/[?？]|吗$|呢$|什么|怎么|如何|怎样|介绍|解释|查一下|多少|几星|还是|\b(?:what|why|how|explain|describe)\b/i.test(text)) {
    return { kind: money ? "balance" : "read" } as const;
  }
  if (!money) return { kind: "other" } as const;
  const match = text.match(/^(?:摩羯[, ]*)?(?:请)?(?:帮我|给我|替我)?\s*(加|增加|转入|给|扣除|扣|减)\s*([1-9]\d{0,6})\s*欧金$/);
  if (match && Number(match[2]) <= 1_000_000) {
    return { kind: "money", amount: Number(match[2]) * (/扣|减/.test(match[1]!) ? -1 : 1) } as const;
  }
  return { kind: /给|加|扣|减|刷|转入/.test(text) ? "clarify" : "balance" } as const;
}
