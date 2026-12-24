declare module "bun:test" {
  export function describe(name: string, fn: () => void): void
  export function test(name: string, fn: () => void | Promise<void>): void
  export const it: typeof test
  export interface ExpectMatcher {
    toBe(expected: unknown): void
    toEqual(expected: unknown): void
    toBeNull(): void
    toBeDefined(): void
    not: ExpectMatcher
  }
  export function expect(value: unknown): ExpectMatcher
}
