export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

/** A promise that knows whether anyone waits for it. `await`, `catch` and `Promise.race` all go through `then`. */
class ObservedPromise<T> extends Promise<T> {
  static override get [Symbol.species]() { return Promise }

  observed = false

  override then<Fulfilled = T, Rejected = never>(
    onFulfilled?: ((value: T) => Fulfilled | PromiseLike<Fulfilled>) | null,
    onRejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null,
  ): Promise<Fulfilled | Rejected> {
    this.observed = true
    return super.then(onFulfilled, onRejected)
  }
}

/** Rejecting it while nobody waits raises no unhandled rejection. The owner checks `promise.observed` instead. */
export function observedDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error: unknown) => void
  const promise = new ObservedPromise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  void Promise.prototype.then.call(promise, undefined, () => {})
  return { promise, resolve, reject }
}
