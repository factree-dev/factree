Read docs/handoff.md before any work. The designs in docs/design/ are the UX target.

This repo is Factree and is built with Factree. A change to behaviour starts as a spec: use the `factree:spec`
skill (in `plugins/factree`) to create or edit `.factree/specs/<capability>/spec.md`, and run `npx factree check` on it.
Specs are local and ignored by git: never commit one. Searches may skip them, so list them by path.

## Commands

- `npm run typecheck`, `npm test`, `npm run build` must all pass before a commit.
- `FACTREE_RUNTIME=fake npm run dev` runs a scripted lane (no model calls) for UI work.

## Architecture rules (reviewers check these)

- One responsibility per file; README.md "Layout" says where things live, and docs/guide.md how the app behaves. Keep both current.
- The event log is the only source of state. The DB is append-only; views are pure folds in `src/shared/`
  (no I/O, no clock), shared by server and UI. New screen state means a new event or a new fold, never a
  mutable table.
- `src/server/runtime/runtime.ts` is the only seam to an agent. Nothing outside `runtime/claude.ts` imports
  the Agent SDK (the CLI only borrows its `PermissionMode` type).
- `lanes/` knows nothing about HTTP; `http/` holds no lane logic.
- A runtime must call `beforeEdit` before changing a file and honour the verdict; that call is how the
  collision radar holds a lane. Lanes wait in arrival order; never let a later lane jump the line.
- The verifier's brief is built by `verify/prompt.ts` from the spec's own text and nothing else. Never pass it
  a lane, a diff, a transcript or a session to resume; anything it must not read goes in `offLimits`.
- The spec format is defined once, in `plugins/factree/skills/spec-format/SKILL.md`. `specs/parse.ts` and
  `specs/validate.ts` implement it; change the three together. Status (draft, approved, proved) is never
  written into `spec.md`: it is derived from events.
- The plan format (`design.md`, `tasks.md`) is defined once, in `plugins/factree/skills/plan/SKILL.md`.
  `specs/plan.ts` implements it; change the two together. Whether a plan is ready is an event (`spec.planned`),
  never a file.
- A build of a plan is one build: task lanes are started only by `lanes/tasks.ts`, in the order
  `shared/build.ts` gives, each from the work already combined. The verifier and the pull request take the combined
  branch (in a multi-repo workspace, the combined branch of each repo), never one task's.
- The branch of a pull request is named in `ship/branch-name.ts`, by plain code; the agent of `ship/namer.ts` only reports
  the type and the written rules, and never asks the person. Never push to `origin` without a lease on the commit that
  was read there, or before `branch.pushing` is logged; a branch is the spec's own by its commits, not by its name.
- Skills hold universal rules only. Nothing about this repo's own conventions goes into `plugins/factree`.
- What is served is a `Workspace` (`git/workspace.ts`): one repo, or a folder in no repo with repos directly below it.
  Both go through the same code: the only repo is named `''`, and an event without `repo` means it. A single repo must
  behave exactly as it did before workspaces. Ask `treesOf`, `workOf` and `cwdOf` (`shared/work.ts`) where a lane's
  work is; never assume `lane.worktree` is a git worktree or that `lane.branch` holds the whole build.
- In a multi-repo workspace paths in events are relative to the root folder, so they start with the repo's name. A
  task changes exactly one repo; the others in its folder are detached worktrees it may only read. Nothing is written
  in a repo's checkout, its `.git/info/exclude` included.
- A proved build gets one pull request per changed repo. Every changed repo is checked before anything is pushed: if
  one cannot take a pull request, none open. The order to merge them comes only from `shared/merge-order.ts`.
- The factory never touches the user's checkout or tracked files: lanes work in worktrees under `.factree/`.
  Three exceptions: a spec lane, which runs in the checkout and may write only under `.factree/specs/`; a plan lane, which runs in the checkout and may write
  only its spec's `design.md` and `tasks.md` (`specs/planner.ts` adds to that `design.md` an answer the person
  gave that the planner left out); and `specs/deleter.ts`, which removes `.factree/specs/<id>/` only on an explicit
  delete by the human, and never commits.
- Specs, designs and tasks live only in `.factree/specs/<id>/`, and no commit or pull request contains one. Code gets
  those paths from `src/shared/home.ts` and never spells them itself.
- A deleted spec is an event (`spec.deleted`), never a removed row: the folds drop the spec and its lanes, and
  the same id loaded afterwards is a new spec. The list's order is each spec's latest activity, kept by the
  fold in `shared/specs.ts`; an agent's ordinary work is not activity.
- The UI is about specs. Home lists them; a spec has four steps (Spec, Plan, Build, Verify) under one strip that
  says where it stands at each. A step says what triggered it and what follows. Anything waiting on a person
  is answerable on the spec's page, in the session dock, on every step. "Lane" is a code word: on spec pages say build, task, planner, verifier, agent.
- Nothing waits for a person unless something is open: a blocked requirement, a validation error, or a
  question an agent asked. Do not add an approval step between stages. The one exception is a spec saved
  by hand (one key, `B`). A proved build ends in a pull request (`ship/pull-requests.ts`), opened by itself.
  Factree never merges: not a pull request, not a build into the person's branch, and it never pushes to that
  branch; `lanes/landing.ts` only discards. No page offers Merge, a key `M`, or a button that runs a stage
  again: a planner that stopped short is resumed from its session. `specs/flow.ts` is where a stage hands on
  to the next.
- Every agent run is shown with `src/web/components/Session.tsx`, at every stage: the whole transcript, and
  every way to step in (answer, message, interrupt, stop, take over). It is shown only in
  `src/web/components/SessionDock.tsx`, the dock at the bottom of the window: a page renders the dock as the
  last child of the content column and never a `Session` of its own. The dock binds `L`, `/` and `Esc`, and `I`, `X`, `T`
  come from `useSessionKeys`; a page binds none of the six. A stage adds its own buttons through
  `actions`; it never builds its own log view. A new kind of thing an agent does becomes a runtime event, so
  it shows up there.
- On a spec's page the dock shows the spec's one conversation (`components/Conversation.tsx`, drawn only by the
  dock) on every step; an agent's session opens from its line (`dockAgent.ts`) and `Esc` goes back. The message
  box under the conversation always goes to the parent; only "Change spec" (`C`, the conversation's, so no page
  binds it) starts a spec writer.
- Every input on a spec's page is in the dock: the cards for what waits (`src/web/waiting.ts` decides,
  `components/WaitingCards.tsx` draws, once), the message box, the buttons. A question the parent is considering
  does not wait (`withoutConsidered`, applied once in `App.tsx`). Above the dock a page has only Delete
  and what moves around. `Y`, `N`, `P` and the hand-saved spec's `B` are bound by the cards, so only while the dock
  is open. An input goes through the `attempt` that `SpecShell` hands down; a page keeps no error line of its own.
  The dock opens by itself once per thing that waits (`dockSeen.ts`), never again for one the person closed it on.
- UI: tokens come from `src/web/theme.css` (handoff §7), CSS Modules per component, no CSS library.
  Lime = progress/pass, amber = needs you, red = fail, blue = running. Every action has a key.
- Agents run shell commands unasked only because the OS sandbox confines them (`SessionRequest.shell`).
  Never auto-allow a command that asks to leave the sandbox, and never widen `writable` beyond what a lane
  needs to do its job.
- Tests never call a model; use `FakeRuntime` or a stub `Runtime`.
- The logo is `docs/logo.svg`, with the same file at `src/web/public/logo.svg`: change both together, and draw no other mark.
- A change under `plugins/factree` bumps the version in its `plugin.json` and the README badge together (CI checks it).
