/**
 * Lightweight multi-topic event bus supporting O(1) subscriber counting
 * so expensive continuous samplers (such as 60fps dynamics or hold timers) stay dormant until subscribed.
 */
export interface TopicBus<TMap extends Record<string, any>> {
  on<K extends keyof TMap & string>(
    topic: K,
    listener: (payload: TMap[K]) => void,
    onCountChange?: (topic: K, count: number) => void,
  ): () => void
  emit<K extends keyof TMap & string>(topic: K, payload: TMap[K]): void
  count<K extends keyof TMap & string>(topic: K): number
  clear(): void
}

export function createTopicBus<TMap extends Record<string, any>>(): TopicBus<TMap> {
  const map = new Map<string, Set<(payload: any) => void>>()

  return {
    on(topic, listener, onCountChange) {
      let set = map.get(topic)
      if (!set) {
        set = new Set()
        map.set(topic, set)
      }
      set.add(listener)
      onCountChange?.(topic, set.size)
      let active = true
      return () => {
        if (!active) return
        active = false
        const cur = map.get(topic)
        if (!cur) return
        cur.delete(listener)
        if (cur.size === 0) map.delete(topic)
        onCountChange?.(topic, cur.size)
      }
    },
    emit(topic, payload) {
      const set = map.get(topic)
      if (!set || set.size === 0) return
      for (const fn of [...set]) fn(payload)
    },
    count(topic) {
      return map.get(topic)?.size ?? 0
    },
    clear() {
      map.clear()
    },
  }
}
