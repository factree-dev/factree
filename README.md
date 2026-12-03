<div align="center">

<img src="docs/logo.svg" alt="Factree" width="96">

# Factree

**The software factory you actually enjoy using.**

Type a sentence. Factree writes the spec, plans it, builds it with parallel agents, proves every scenario and opens the pull request. It stops only when it needs you.

[![version](https://img.shields.io/badge/version-0.21.0-black)](plugins/factree/.claude-plugin/plugin.json)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#quick-start) · [How it works](#how-it-works) · [The screens](#the-screens) · [The plugin](#the-plugin) · [Develop](#develop)

</div>

<p align="center"><img src="docs/screenshot.png" alt="A spec in Factree: the four steps across the top, its scenarios, and the session dock at the bottom" width="900"><br><sub>A spec's page, with a scripted run.</sub></p>

## Why Factree

- **Everything is a spec.** Requirements and scenarios with permanent ids, grounded in your code.
- **No approval clicks.** Each step hands on to the next. Only an open question, a permission or a spec you edited by hand waits for you.
- **Parallel builds.** One agent per task, each in its own git worktree. Agents that want the same file take turns.
- **Proved, not claimed.** A fresh verifier that never saw the build proves each scenario with evidence.
- **One repo or several.** Start it in a repo, or in the folder above your repos: one spec can then change several of them.
- **You can always step in.** Every agent's whole session is in one dock: answer, message, interrupt, stop or take over.
- **Your repo stays yours.** Specs, worktrees and the event log live in `.factree/`, outside git. Factree never merges.

## Quick start

Needs Node.js 22.13+, git and a Claude Code login. The [GitHub CLI](https://cli.github.com) (`gh`) is needed for pull requests.
Factree is not on npm yet, so run it from a clone:

```sh
git clone https://github.com/factree-dev/factree
cd factree
npm install
npm run build
cd /path/to/any/git/repo
node /path/to/factree/dist/server/cli.js     # what `npx factree` will run once published
```

To work across repos that sit side by side, start it in the folder above them: see [Several repos](#several-repos).

Options: `--port <n>`, `--no-open`, `--max-lanes <n>`, `--permission-mode acceptEdits|default|auto|bypassPermissions`, `--use-api-key`, `--ask-before-commands`, `--no-pr`.
`factree check [id]` validates specs; `factree approve <id>` approves one from a terminal.

Agents bill your Claude Code login, like your own terminal sessions. An `ANTHROPIC_API_KEY` exported in your
shell is not passed to them unless you start Factree with `--use-api-key`.

**Coming from 0.19 or earlier?** This is a new product. The `/factree:build`, `/factree:review`, `/factree:ui` and
`/factree:init` commands and the companion page are gone: the app builds, verifies and opens the pull request. The
old version is in this repo's history.

## How it works

Everything is a spec moving through four steps.

1. **Spec.** Type a sentence on the home page. Claude reads your code, asks you at most three questions on the
   page, and writes `.factree/specs/<name>/spec.md`, which git ignores. You read it as a story:
   scenario cards, with vague words flagged, and a flow. If nothing in it is open, it goes on by itself; nobody has to
   approve it. A requirement blocked by an open question holds it back until you answer.
2. **Plan.** Build starts a planner first. It reads your code and writes two files beside the spec:
   `design.md` (the approach, the existing patterns it follows, its decisions) and `tasks.md` (the spec split
   into tasks, each saying which scenarios it covers, which files it touches and which tasks it depends on). It
   may ask you to confirm at most three decisions. Nobody approves a plan: a ready one builds by itself. A plan
   with a gap (a scenario no task covers, an unknown id, a circle, a cited file that does not exist) builds
   nothing and says why.
3. **Build.** One agent per task, each in its own copy of the repo (a git worktree on its own branch), as many
   at once as the plan allows: a task waits for the tasks it depends on, and tasks that list the same file take
   turns. Each starts on top of the work already landed, and their work is combined into one build. A task that
   fails holds back only what depends on it, and can be retried alone.
4. **Verify.** When the last task has landed, one more agent starts by itself, once, on the combined build. It
   has never seen the build: it gets only the spec's behaviour and the running software, and proves each
   scenario with evidence. A scenario that fails can be sent back to build with one key (one agent, no new
   plan); the verifier runs again when the fix lands.

When every scenario is proved, Factree pushes the build and opens a pull request for it, by itself. Merging
the pull request is yours.

### The screens

- **The sidebar** lists every spec in one list, the one that last had something happen to it first (written or
  edited, approved, planned, an agent of its started, asked you something or finished), each
  with its four steps as coloured dots and where it stands in a few words. `[` and `]` step through them;
  `\` (or the arrow on the sidebar) collapses it to a rail of dots.
- **Home** (`0` or `N`): the box that starts a new spec from a sentence, and anything being written.
- **A spec** (`1` Spec, `2` Plan, `3` Build, `4` Verify): the same strip sits on top of all four steps, and
  everything you say to the factory goes through the session dock at the bottom, whichever step you are on.
  `D` on any step deletes the spec: a dialog names what goes (its folder, which is not in git and cannot be brought
  back, every agent run, running ones stopped, and their worktrees and branches, unmerged work included) and nothing is removed until
  you press Enter. Code already merged into your branch stays, and nothing is committed for you.
  A spec saved by hand waits for one key, `B`, on a card in the dock; nothing else starts a planner or a build.
  Spec: tabs `S` story, `C` scope, `Q` open questions, `F` flow, `R` raw.
  Plan: `X` stop the planner. A planner that stopped short is resumed from its session's message box.
  Build, one row per task: `J/K` tasks · `R` retry the selected task · `X` stop its agent · `T` take over ·
  `Z` discard the build.
  Verify: `J/K` scenarios · `B` send back · `V` verify again (both are buttons of the dock).

### Pull requests

When a verifier finishes with every scenario proved, Factree pushes the build to a branch on `origin`
and opens a pull request against the branch you have checked out, using the GitHub CLI (`gh`). The branch
holds the build's own commits and no spec, design or task list; the description gives the spec's purpose and
lists each scenario and how it was proved. A later build of the same spec updates the same pull request. Your own
branch is never touched.

The branch is named the way the repo names its branches:

1. by the rule written in `CLAUDE.md`, `AGENTS.md` or `CONTRIBUTING.md` (also in `.github/` or `docs/`), the first
   that states one;
2. with no rule, in the style that more than half of the 30 most recently merged pull requests share, leaving out
   `factree/`, `dependabot/` and `renovate/` branches, if at least 5 are left;
3. otherwise `<type>/<spec>`, the type being `feat`, `fix`, `docs`, `refactor` or `chore`.

A short agent, the branch namer, reads the rules and picks the type. It never asks you anything, and after 3 minutes
the pull request opens without it, from `feat/<spec>`. A ticket the style wants comes from the spec's `sources`, and is
left out when there is none. A branch that Factree did not push for the spec is never overwritten: the name gets `-2`,
`-3` and so on. While a spec's pull request is open, later builds go to its branch, whatever the rule says by then.

No pull request is opened, and the Verify step says why, when the repo has no `origin`, `gh` is missing or not
signed in, or your branch is not on `origin`. `--no-pr` turns the step off. Factree never merges a build: with no pull
request, the Build step names the branch that holds it, for you to merge yourself.

### Several repos

Start Factree in a folder that is in no git repo and has git repos directly below it, and it serves them all as one
workspace, with `.factree/` in that folder. Started inside one of the repos, it serves that repo alone, as ever.

- **Which repos belong:** the folders directly below that have their own git directory and at least one commit, read
  again each time an agent starts. The terminal names them, and any folder left out with the reason.
- **Plan:** each task changes exactly one repo, and its `touches` start with the repo's name
  (`backend/app/links.rb`). A task that touches no file, two repos or a file in no repo builds nothing, and the Plan
  step says why.
- **Build and Verify:** every agent's folder is laid out like the root folder: each repo under its own name, as a git
  worktree with the work combined there so far, or else the commit you have checked out, beside copies of the root's
  own files whose names do not start with a dot. Subfolders that are not repos are not copied. A task's agent changes
  its own repo and can read the others. The build is verified once, as a whole, when the last task of every repo
  has landed. A fix sent back from Verify may change every repo.
- **Pull requests:** one in each repo the build changed, against the branch checked out there, its branch named by
  that repo's own rules. Factree checks every changed repo before it pushes anything: if one cannot take a pull
  request, none open, and the Verify step names it and says why. If a push is refused after that, the pull requests
  that did open stay; verify again (`V`) to open the missing one. With more than one, each description lists them
  all under "Merge in this order".
- **Discard and delete** clear up in every repo.
- **On the pages,** the top bar names the folder and its number of repos, each task shows its repo, and pull requests
  read "backend #12".

### Sessions

Every agent run is shown the same way and in the same place: the session dock, a one-line bar at the bottom of
the window on every step of a spec's page, and on the home page while a spec is being written. The bar names the
agent of the step you are looking at, its state and what it is doing; `L` or a click opens it to the lower half
of the window, and it stays open or closed as you left it, except that it opens by itself once for each new
thing that waits on you. `I`, `X` and `T` reach that agent either way.

- **What waits on you:** on a spec's page, a card for every question, permission request and held collision of
  that spec's agents, and for a spec saved by hand or not ready, sits at the top of the open dock on every step
  and names who asks. The bar counts them ("2 need you"), open or closed. `Y`, `N`, `P` (let them pair) and `B`
  (build) act on the first card of their kind, only while the dock is open. "1 needs you →" in the top bar leads
  to the spec's page with the dock open.

Drag the open dock's top edge, or the expanded sidebar's right edge, to resize it. `Tab` reaches both edges: the
arrow keys move the focused one, `Enter` or a double click puts it back to its default size. The browser
remembers both sizes.

- **See everything:** what the agent says, its reasoning when the model shares it, and every action with what
  it was asked to do and what came back (click an action to open it). While it is generating, a live line says
  how much it has produced.
- **Step in:** type a message (`/` opens the dock with the cursor in its message box), which it reads while it
  works; `I` interrupts what it is doing and waits for your next message; `X` stops it; `T` copies the command to
  take it over in a terminal.
- **Change the spec:** on the Spec step, with no spec writer running, the message box starts one: say what should
  change and press "Change".
- **When an input fails,** a red line above the message box says so, and what you typed stays.
- **Resume:** a build that stopped short (the server restarted, you stopped it, it failed) keeps its work.
  `R` on Build, or the Resume button in its session, carries on in the same session and worktree; type a
  message first to tell it what to do next. Stopping the server stops running agents; resume them after.

### Details

- **Specs** are files in `.factree/specs/`, on this machine only: Factree adds `.factree/` to
  `.git/info/exclude`, so they never show in `git status` or reach a commit, and a `specs/` folder of your repo's
  own is left alone. They are in the Factree format: OpenSpec requirement and scenario blocks with permanent
  ids (`R2.S1`), plus scope, decisions, open questions and an optional flow. Edit them from the page (the dock's
  message box on the Spec step), with `/factree:spec` in Claude Code, or by hand; the page follows the file.
  Plain OpenSpec files read too.
- **Nothing waits for you unless something is open.** A spec an agent wrote or changed with no validation
  error and no requirement blocked by an open question is approved by the flow when the agent finishes, and its
  planner starts by itself; the build and the verifier follow the same way. A spec you wrote or edited by hand
  waits for one key, `B`, which approves it in your name and plans it, so a half-saved file starts nothing.
  Approval lapses when the spec's behaviour (Purpose, Scope, Requirements, Sketch) changes.
  Merging is always yours: Factree never merges.
- **Shell commands run without asking**, inside the operating system's sandbox (built in on macOS; needs
  bubblewrap on Linux). An agent's commands can write only in its own worktree, the repo's git directory (so it
  can commit) and temp folders, and can use local ports. A command that needs more than that still asks, and
  the card says why. `--ask-before-commands` brings back asking before every command; on a machine with no
  sandbox, that is what happens anyway.
- **What still asks:** a command that has to leave the sandbox, access to a network host, and reading a file
  outside the agent's folder and its temp folder. Headless Chrome cannot start inside the macOS sandbox, so an
  agent that needs a browser asks for one; it is told to start it once and keep using it.
- **The spec writer** works in your checkout but may write only under `.factree/specs/`: its file tools are
  held to that folder and its shell commands are denied writes to everything beside it, the event log included.
  (On Linux a shell command can still create a file or folder that did not exist when the session began.) **The
  planner** works there too and may write only its spec's `design.md` and `tasks.md`. An answer you gave
  the planner is recorded under the design's Decisions with your name.
  Every other agent works in a worktree under `.factree/`, which Factree adds to `.git/info/exclude`.
- **One build:** as each task lands, the build so far is merged into its branch, so the newest combined branch
  always holds the whole build. That branch is what the verifier starts from and what the pull request offers. Work that
  does not merge with the build fails its task ("does not combine with T1"); retry starts a new agent for it
  on top of the build as it stands.
- **The verifier** cannot edit files, and the build's worktree, `.factree/specs/`, the event log and Claude
  Code's session transcripts are fenced off from its file tools and shell commands. It is briefed by Purpose, Scope,
  Requirements and Sketch only, never Code, Decisions or Observations.
- **Several agents at once:** up to `--max-lanes` run together (default 6); the rest queue. Before an agent
  edits a file another running agent got to first, it is paused until that one finishes, then builds on its
  work. Each gets ten ports of its own (`PORT`, `FACTREE_LANE_PORTS`).

In the code, an agent run is called a lane.

## The plugin

`plugins/factree` is a Claude Code plugin holding Factree's skills. Factree loads it into every lane it starts.
To use the skills in your own sessions:

```
/plugin marketplace add factree-dev/factree
/plugin install factree@factree
```

- `/factree:spec <requirement, file, URL or ticket>` turns a requirement into `.factree/specs/<capability>/spec.md`,
  grounded in the code: it reads first, asks at most three questions, writes, validates, and stops for your
  approval. It never writes code.
- `/factree:plan <capability>` plans the build of an approved spec: it reads the code, follows the patterns it
  finds, and writes `design.md` and `tasks.md`. It defines the plan's format.
- `factree:spec-format` is the format reference the other skills and lanes load.

`factree check [id]` validates specs from a terminal. This repo is built the same way, so
its own specs are local too.

## Develop

```sh
npm run dev          # server (restarts on change) + Vite on http://localhost:5173
npm test             # node:test, no model calls
npm run typecheck
FACTREE_RUNTIME=fake npm run dev   # scripted lanes: work on the UI without spending anything
```

The scripted planner writes one task per requirement. Point `FACTREE_FAKE_PLAN` at a folder to script it
instead: its `design.md` and `tasks.md` are used as the plan, each line `question | recommended` of its
`questions.md` is asked first, and a file called `fail` makes the planner fail. A scripted task agent writes the
files its task touches; a task whose name contains `[fail]` fails until retried, and two whose names contain
`[clash]` do not combine. The scripted branch namer reads lines like "Name branches `feature/<description>`"; set
`FACTREE_FAKE_NAMING` to its report as JSON (`{"type":"fix","claude_rule":"work/{id}"}`), or to `fail`, to script it.
`FACTREE_FAKE_STEP_MS` sets the pause between steps.

## Layout

```
src/shared/     event vocabulary and the projections: lanes, race numbers, specs with their plan, build and
                scoreboard; build.ts says where a plan and a build stand and which tasks may start;
                pushed.ts says which branches of origin Factree pushed for a spec; work.ts where a lane's work is,
                repo by repo; merge-order.ts in which order a build's pull requests are merged
                (pure; used by server and UI); home.ts owns the paths of `.factree/` and its specs folder
src/server/
  eventlog/     append-only SQLite log + subscriptions
  git/          repo.ts (repo discovery, worktrees, diff stats),
                workspace.ts (what is served: one repo, or a folder and the repos directly below it)
  runtime/      the agent seam: runtime.ts (interface), claude.ts (Agent SDK), fake.ts,
                session-env.ts (which credential a lane bills), off-limits.ts (paths a session may not read),
                session-temp.ts (the agents' temp folder, readable unasked),
                readable.ts (other folders a session may read unasked: the repos beside its own)
  lanes/        service.ts (lifecycle: worktree → session → events → outcome), slots.ts (lane cap),
                folders.ts (a lane's folder, with a worktree per repo: laid out, committed, measured, removed),
                confinement.ts (what a lane's shell commands and edits may change),
                collisions.ts + radar.ts (who holds which file, who waits), landing.ts (discard),
                tasks.ts (a build of a plan: starts task lanes in order, combines what lands into one build)
  specs/        parse.ts (spec reader), validate.ts (errors, warnings, vague words), watcher.ts (files -> log),
                approvals.ts (draft -> approved), writer.ts (spec from a sentence),
                plan.ts (plan reader and readiness check), planner.ts (the planner lane, its questions, resuming it),
                task-brief.ts (what one task's agent is told), builds.ts (plan or build, retry, resume, send back),
                deleter.ts (delete a spec: forget it, stop its agents, remove its folder, worktrees and branches)
  verify/       verifier.ts (fresh-context verify lanes), prompt.ts (what the verifier is told)
  ship/         pull-requests.ts (which repos a proved build changed, checked first, then opened in merge order),
                repo-pull-request.ts (one repo's checks, push and pull request), pr-body.ts (what it says),
                namer.ts (the agent that reads the written rules and picks the type), branch-name.ts (decides the name),
                branch-style.ts (patterns, and the one the merged branches share), free-branch.ts (a name free on origin)
  http/         JSON API, SSE stream, static UI
  app.ts        composition root      cli.ts   the `factree` command      spec-commands.ts   check, approve
plugins/factree/   the Claude Code plugin: skills/spec, skills/plan, skills/spec-format
src/web/        React UI (CSS Modules, tokens in theme.css): App.tsx is the shell, pages/ the stations,
                standing.ts where a spec stands at each station (the words and links that connect them),
                deletion.ts what deleting a spec takes with it (the confirmation's lines),
                components/SessionDock.tsx the session dock, the only place Session.tsx is drawn,
                dock.ts the dock's words (who, state, "No session: …") and which agent a page docks,
                dockOpen.ts whether the dock is open (the person's setting, kept in the browser),
                waiting.ts what waits on the person, in order, and the words that count it,
                dockSeen.ts opens the dock once per thing that waits (which were seen, kept in the browser),
                attempt.ts carries out an input and keeps the one line that says it failed,
                in components/: WaitingCards.tsx the dock's cards and their keys, MessageBox.tsx its message box,
                Notice.tsx the red line, NoSession.tsx the dock's body on a step with no agent,
                panelLimits.ts how small and large the sidebar and the dock may be in a given window,
                panelSize.ts the sizes the person gave them (kept in the browser),
                components/PanelEdge.tsx the edge that resizes either of them,
                public/logo.svg the logo, the same file as docs/logo.svg (a test keeps them equal)
scripts/        dev.mjs (`npm run dev`), version-bump.sh (CI: a plugin change bumps its version and the README badge)
docs/           handoff.md (the plan), design/ (the UX target), logo.svg
tests/
```

Every view is a fold over the event log (`src/shared/lanes.ts`), which is what will make replay possible.

## Status

| Step | |
|---|---|
| Spec · Plan · Build · Verify | working, end to end, ending in a pull request |
| Review · Monitor · Replay | planned: see [docs/handoff.md](docs/handoff.md) and the designs in [docs/design/](docs/design/) |

## License

[MIT](LICENSE)
