/** What the editor knows about a folder. The desktop reads it from disk and Git, and the browser from a sample. */
export interface Repository {
  readonly name: string
  /** Why there is no history, for example because the folder is not in Git. Files still open and save. */
  readonly withoutHistory?: string
  files(): Promise<readonly string[]>
  /** A file on disk, or in a commit. */
  read(path: string, commit?: string): Promise<FileContent>
  /** Write `text` if the file still holds `expected`, where `undefined` means that there is no file. */
  write(path: string, text: string, expected: string | undefined): Promise<WriteResult>
  /** How the files on disk differ from the last commit. */
  status(): Promise<Status>
  /** Newest first, and every commit before its parents. */
  history(): Promise<History>
  /** What a commit changed compared to its first parent. */
  changesIn(commit: Commit): Promise<readonly FileChange[]>
}

export type FileContent = { readonly text: string } | { readonly reason: string }
export type WriteResult = "saved" | "changed"

export interface FileChange {
  readonly path: string
  readonly kind: "added" | "modified" | "deleted"
}

export interface Status {
  /** The branch, or a short commit hash when none is checked out. */
  readonly branch: string
  /** The commit that `changes` compare to. A new repository has none. */
  readonly head?: string
  readonly changes: readonly FileChange[]
}

export interface Ref {
  readonly name: string
  readonly kind: "branch" | "remote" | "tag"
  readonly current?: boolean
}

export interface Commit {
  readonly hash: string
  readonly parents: readonly string[]
  readonly author: string
  /** Milliseconds since 1970. */
  readonly time: number
  readonly subject: string
  readonly refs: readonly Ref[]
}

export interface History {
  readonly commits: readonly Commit[]
  readonly head?: string
  /** Older commits exist but are left out. */
  readonly truncated: boolean
}

export const noStatus: Status = { branch: "", changes: [] }
export const noHistory: History = { commits: [], truncated: false }
