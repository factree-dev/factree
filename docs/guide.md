# Guide

The full reference. For the short version, see the [README](../README.md).

[How it works](#how-it-works) · [The screens](#the-screens) · [Pull requests](#pull-requests) · [Several repos](#several-repos) · [Sessions](#sessions) · [Details](#details) · [The plugin](#the-plugin)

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

## The screens

- **The sidebar** lists every spec in one list, the one that last had something happen to it first (written or
  edited, approved, planned, an agent of its started, asked you something or finished), each
  with its four steps as coloured dots and where it stands in a few words. `[` and `]` step through them;
  `\` (or the arrow on the sidebar) collapses it to a rail of dots.
- **Home** (`0` or `N`): the box that starts a new spec from a sentence, and anything being written.
- **A spec** (`1` Spec, `2` Plan, `3` Build, `4` Verify): the same strip sits on top of all four steps, and
  everything you say to the factory goes through the dock at the bottom, whichever step you are on.
  `D` on any step deletes the spec: a dialog names what goes (its folder, which is not in git and cannot be brought
  back, every agent run, running ones stopped, and their worktrees and branches, unmerged work included) and nothing is removed until
  you press Enter. Code already merged into your branch stays, and nothing is committed for you.
  A spec saved by hand waits for one key, `B`, on a card in the dock; nothing else starts a planner or a build.
  Spec: tabs `S` story, `O` scope, `Q` open questions, `F` flow, `R` raw.
  Plan: a planner that stopped short is resumed from its session's message box; `X` there stops a running one.
  Build, one row per task: `J/K` tasks · `R` retry the selected task · `Z` discard the build.
  Verify: `J/K` scenarios · `B` send back · `V` verify again (both are buttons of the dock).

## Pull requests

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

## Several repos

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

## The dock: one conversation per spec, and every session

Everything said to the factory goes through one place: the dock, a one-line bar at the bottom of the window on
every step of a spec's page, and on the home page while a spec is being written. `L` or a click opens it to the
lower half of the window, and it stays open or closed as you left it, except that it opens by itself once for each
new thing that waits on you.

On a spec's page it shows that spec's **conversation**, the same on all four steps: what you said, what its parent
agent replied, and a line for what happened under it (an agent started or finished, a question or permission it
asked, a stage handed on), each with its time and who it is about (`spec`, `plan`, `T3`, `verify`, `name`). The
closed bar names the spec and shows the latest line.

- **Say something:** the message box (`/` opens the dock with the cursor in it) always goes to the parent.
- **What the parent does:** it replies; passes a message to a running agent ("tell T3 to …"), and the conversation
  says it was delivered, or why not; answers an agent's question when the spec or your own words already settle it,
  naming which; and stops one agent or all of them when you ask. It cannot start, resume or approve anything,
  change the spec, push or merge, and it tells the verifier nothing. It calls a model only when you write or an
  agent asks, so a quiet build costs nothing extra; the top bar counts what it spends.
- **Change the spec:** type what should change and press "Change spec" (`C`; `Esc` leaves the box first). A new
  spec writer starts with those words. While one is at work the button is off.
- **Open one agent:** "open ▸" on its line shows its whole session in the dock. "← Conversation" or `Esc` goes
  back, to the place you left.
- **A question** is a line in the conversation and a card above it; answer on either. While the parent is looking
  at a question there is no card and nothing counts it as waiting on you.

On the home page a spec being written has no file yet, but it already has its conversation: the dock shows it, starting with the sentence the person typed, and a message there goes to the writer. Its line opens the writer's session, and `Esc` goes back. Once the writer names the spec, the same lines are that spec's conversation. A writer that ended without a spec shows its session.

- **What waits on you:** on a spec's page, a card for every question, permission request and held collision of
  that spec's agents, and for a spec saved by hand or not ready, sits at the top of the open dock on every step
  and names who asks. The bar counts them ("2 need you"), open or closed. `Y`, `N`, `P` (let them pair) and `B`
  (build) act on the first card of their kind, only while the dock is open. "1 needs you →" in the top bar leads
  to the spec's page with the dock open.

Drag the open dock's top edge, or the expanded sidebar's right edge, to resize it. `Tab` reaches both edges: the
arrow keys move the focused one, `Enter` or a double click puts it back to its default size. The browser
remembers both sizes.

In an agent's session:

- **See everything:** what the agent says, its reasoning when the model shares it, and every action with what
  it was asked to do and what came back (click an action to open it). While it is generating, a live line says
  how much it has produced.
- **Step in:** type a message, which it reads while it works; `I` interrupts what it is doing and waits for your
  next message; `X` stops it; `T` copies the command to take it over in a terminal. With the dock closed, the
  three still reach the agent the bar names.
- **When an input fails,** a red line above the message box says so, and what you typed stays.
- **Resume:** a build that stopped short (the server restarted, you stopped it, it failed) keeps its work.
  `R` on Build, or the Resume button, carries on in the same session and worktree; to tell it what to do next,
  type that in its session's message box first. Stopping the server stops running agents; resume them after.

## Details

- **Specs** are files in `.factree/specs/`, on this machine only: Factree adds `.factree/` to
  `.git/info/exclude`, so they never show in `git status` or reach a commit, and a `specs/` folder of your repo's
  own is left alone. They are in the Factree format: OpenSpec requirement and scenario blocks with permanent
  ids (`R2.S1`), plus scope, decisions, open questions and an optional flow. Edit them from the page ("Change
  spec" in the dock), with `/factree:spec` in Claude Code, or by hand; the page follows the file.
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
- **The model:** build agents start on `sonnet`, to spend less; `--build-model <m>` names another model, and
  `--build-model default` means your Claude Code default. A second attempt (a retried task, a scenario sent back from
  Verify) always runs on your default, and so do the spec writer, the planner, the verifier and the branch namer. A
  resumed agent keeps the model it was started with.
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
