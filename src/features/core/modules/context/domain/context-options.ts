/** Сохраняет порядок и подписи обязательных вариантов. Приложение само задаёт допустимые дополнения. */
export function resolveContextOptions<T extends { identity: string }>(
  presets: readonly T[],
  additions: readonly T[],
  accept: (option: T) => boolean,
): T[] {
  const identities = new Set(presets.map(option => option.identity))
  const result = [...presets]
  for (const option of additions) {
    if (option.identity && !identities.has(option.identity) && accept(option)) {
      identities.add(option.identity)
      result.push(option)
    }
  }
  return result
}
