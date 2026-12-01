export type CreateUnifiedRequestInput = Omit<IUnifiedRequest, 'messages'> & {
  messages: UnifiedRequestMessage[]
}

export type CreateUnifiedTextRequestInput = Omit<CreateUnifiedRequestInput, 'messages'> & {
  content: UnifiedRequestMessageContent
}

export const createUnifiedRequest = <T extends CreateUnifiedRequestInput>(input: T): T => ({
  ...input,
  messages: input.messages
})

export const createUnifiedTextRequest = <T extends CreateUnifiedTextRequestInput>(
  input: T
): IUnifiedRequest & Pick<T, 'stream'> => {
  const { content, ...request } = input

  return createUnifiedRequest({
    ...request,
    messages: [{
      role: 'user',
      content
    }]
  })
}
