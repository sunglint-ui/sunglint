# Editor

Browse, edit and save the files of a folder, compare them with the last Git commit, and see the history as a branch graph. The browser version shows a small sample project, because a page cannot run Git.

```bash
bun run dev:macos
```

## Structure

Views never touch files or Git. They go through one interface, which has a desktop and a browser implementation.

```text
desktop.tsx → git.ts ────┐
                         ├→ repository.ts → workspace.ts → sidebar.tsx  (files, changes and history)
web.tsx     → sample.ts ─┘                    │          └→ content.tsx  (tabs with files and changes)
                                              ├→ document.ts  (state of one open file)
                                              ├→ tabs.ts      (state of the open tabs)
                                              └→ graph.ts     (lanes of the branch graph)
```

The sidebar opens things, and the content shows them. They only meet in `workspace.ts`, so switching the list never changes the tabs. Hiding the sidebar with `Cmd+B` keeps its lists as they are, and asking for a list brings it back. The colours come from `theme.tsx`, where gold only marks what the user or a commit has changed.

A call to the repository is asynchronous and can start a process, so a view asks once per change and drops an answer that comes too late.

## Invariants

| ID | Invariant | Modules | Test |
| :--- | :--- | :--- | :--- |
| **ED-1** | Only the user can drop an edit. A file that changes on disk meanwhile becomes a conflict. | document ← workspace | [document.property.test.ts](test/document.property.test.ts) |
| **ED-2** | Saving replaces only the text that the editor last read. | workspace → repository | [git.test.ts](test/git.test.ts), [app.test.tsx](test/app.test.tsx) |
| **ED-3** | A file that was not edited is written back byte for byte, and an edit keeps the file's line endings. | document → repository | [document.property.test.ts](test/document.property.test.ts) |
| **ED-4** | Git is only read. Settings inside a repository cannot start a program. | git | [git.test.ts](test/git.test.ts) |
| **ED-5** | Each line of the graph runs unbroken from a commit to its parent, and no two lines share a lane. | repository → graph → history list | [graph.property.test.ts](test/graph.property.test.ts) |
| **ED-6** | One tab is active while any is open. Opening a tab can only replace the one that the user has not kept. | tabs | [tabs.property.test.ts](test/tabs.property.test.ts) |
| **ED-7** | A file is held exactly as long as its tab is open, and a file with edits closes only with the user's consent. | workspace → tabs, document | [tabs.property.test.ts](test/tabs.property.test.ts), [app.test.tsx](test/app.test.tsx) |

ED-1 relies on ED-7: an edit lives in the document, and the document lives as long as the tab. ED-5 relies on the repository listing every commit before its parents.
