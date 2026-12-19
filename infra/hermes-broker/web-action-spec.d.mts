export type WebActionSpec = Readonly<{
  id: string
  key: string
  handler: string
  scope: string
  title: string
  link: string
  fields: Readonly<Record<string, readonly unknown[]>>
}>
export const WEB_ACTIONS_SPEC: readonly WebActionSpec[]
export const WEB_ACTION_PAGES: readonly string[]
