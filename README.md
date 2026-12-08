# PAL for VS Code

See the decisions your code must keep, follow each one to its code and tests, and steer the agent that changes them. The extension is the editor side of [PAL](https://github.com/pal-lang): everything it shows comes from `pal-cli lsp serve`, which it starts for you.

Use an extension and a `pal-cli` from the same build. Node.js 24 is required for `pal-cli`.

Not released yet. It builds as a local `.vsix` that also installs in Cursor.

## Setup

1. Install `pal-cli` ([`@pal-lang/cli`](https://github.com/pal-lang/cli/blob/main/README.md)) and run `pal-cli init` in your project.
2. Install the extension and open a folder that has a `pal.toml`.
3. If `pal-cli` is not on your `PATH` or in the workspace's `node_modules/.bin`, set **`pal.cliPath`** to its executable. Use an extension and a CLI from the same build; the extension tells you when they differ.

## What you see

- **PAL in the status bar.** In a workspace with a `pal.toml`, one item at the left of the status bar shows what is open, with the numbers the Worklist's groups show: a person icon with the count for you, a robot icon with the count the agent closes, and an error icon with the count to implement or blocked when there is any. It shows a check mark and PAL when the saved code honours PAL. The tooltip says the same in words, per project when there are several. Click it to open the Worklist.
- **A build mismatch, said.** When the extension and the `pal-cli` it started come from different builds, no view shows data. The Worklist, Decisions and Notes views, a notification and the status bar (a warning icon and PAL) say which side is older and the fix: update `pal-cli` or set `pal.cliPath`, or install the extension from the same build. The PAL output names both.
- **Decisions next to code.** `.pal` files are highlighted. In Python, TypeScript, JavaScript and Vue comments, the markers `pal-intent:`, `pal-anchor:` and `pal-proof:` stand out.
- **Stages as the code honours them.** In PAL, a stage the code does not honour yet is dim, a declared one is dim and italic, and an unresolved one is underlined.
- **Both ways navigation.** Hover and go to definition from a stage to its code, from a decision to its markers and tests, and back from a marker, proof tag or call to its PAL.
- **The Worklist** in the PAL side bar, from your saved files, grouped by who closes each row:

```text
For you (2)
  credential database files are accessible only to their owner        [private_db] · pal/backend/auth.pal:2
    Marker · AuthStore.__init__                                       app/auth.py:42-54
    Helper changed · AuthStore._connect · now `ON`                    app/auth.py:72-76
  sharing a task opens a native share sheet                           [share_todo] · pal/frontend/App.vue.pal:24
    Helper changed · shareTask · now `!shareAction`                   frontend/src/share.js:1-11
The agent closes (3)                                                  (collapsed)
To implement (1)
Blocked until the code and PAL agree (1)
```

  A rule is shown by its slug, the name its markers carry, so the names become familiar; its place is the description, its words are the first line of its tooltip and one click away in PAL, and what changed about it (edited, moved, no longer matching) is the first line of its tooltip. Each row says what it is in plain words (Changed code, Helper changed, Wording to agree, Marker, Test, Stage) before what it names. Two rows say more than their kind: a rule asked about again because a decision it serves was reworded reads "Still holds under the new [slug]?" (its own words did not change), and code PAL reads for the first time reads "First check", not changed. A row keeps the condition as the code has it now when PAL states one; the tooltip holds PAL's full words, the place and the commands. An open row's icon and colour say whose it is: a person in the theme's warning colour for you, a robot in a muted colour for the agent, an error icon for work to implement. Markers, tests and other rows that are only shown have a dim icon of what they are. A rule with rows for you and for the agent is listed in both groups, each time with its own rows; the number on each group counts the rows it lists. Implementation work under a rule whose other rows the agent closes is under **Blocked until the code and PAL agree**, since those rows wait for it.

  The PAL icon in the activity bar carries a badge with the number waiting for you. In the Explorer and on editor tabs, each file that holds something for you (the code a row is about, or its rule) is marked **P** in purple; its tooltip says how many rows wait there ("PAL: 7 waiting for you"). A letter, not a number, so it is not read as the count of problems VS Code puts beside it. Folders and files with only the agent's rows have no mark.

  **Group by Changed Code** (toolbar) lists each changed place under For you once: its routine, its lines and how many rules reach it, with those rules under it. A helper four rules call is one row there instead of four. **Group by Rule** goes back; the choice is kept for the workspace. Grouped by rule, a rule's row sits under the row of the rule it serves (`^^`), at any depth (grouped by changed code the rows stay side by side, each with the rules that serve it listed beneath): reword one decision and it is one row that starts with "(6)", the number of rows nested under it, and says "6 under it wait too", the rules PAL asks about again beneath it, and beneath those the rules that serve them with nothing open, dimmed and not counted. When nothing waiting for you is about changed code (a rewording only), both groupings list the same rows, and choosing one says so.

  Click a row to open what it is about: the rule in PAL in the first editor group, the code in the second, both at once (with one group open, the editor is split first and its tabs stay in the first group; a group that holds only the editor's own tabs, such as an agent chat, is passed over and the code opens to the side of the PAL file), each in a preview tab, so clicking through rows does not pile up tabs. A row with only one side opens it in the active group. The lines are highlighted, not selected, with a mark in the scroll bar, and the cursor goes to the first of them. A row's description ends with its place (`app/auth.py:72-76`), and the first line of its tooltip says what it opens:

  | Row | PAL side | Code side |
  | --- | --- | --- |
  | A rule (by its words) | the rule: its line, wording and `??` cases | its marker and the lines it governs |
  | Marker | the rule | the marker and the lines it governs |
  | Changed code | the rule | the routine that changed, its marker line shaded stronger; PAL knows that the routine changed, not which line |
  | Helper changed | the rule | the routine this rule's code calls that changed |
  | Test | the case | the test: its `pal-proof:` tag through the test's first line |
  | Wording to agree | the rule | the marker |
  | Previous location | where it was at the last agreement | where it was at the last agreement |
  | A changed place (grouped by changed code) | - | the routine that changed |

  The places are from the last save. When the file has unsaved changes, the status bar says "PAL: lines are from the last save; save to refresh." A marker or tag that moved up to 20 lines is found and highlighted where it is now; one that is gone is shown where it was, and the status bar says "PAL: this place moved since the last save." The highlight goes when you open another row, edit the file, or move the cursor out of it once four seconds have passed. A click keeps the focus in the Worklist; **Enter** on a row moves it to the code. A group's header only expands; a rule's row only opens, and its arrow expands it.

  The view is empty only when the saved code honours PAL; when the PAL server is not running it says so, with **Show output**.
- **Decisions** in the PAL side bar, below the Worklist: every rule of the project, from your saved files, under the decision it exists because of (the rule's `^^` line), so you can read the application's commitments top down:

```text
Decisions                                                         2 decisions · 22 rules
  1 rule: passwords, tokens, and card data never reach logs       1 proposed · 1 no test
  3 rules: every API response body is {data, error, trace_id}     3 proposed · 3 no test
    Marked at
      errors.py:20-21                                             backend/app/core
    Open: 1 for you, 2 for the agent
    served at POST /auth/register                                 [register_route] · proposed · no test
    served at POST /auth/login                                    [login_route] · proposed · no test
    a 5xx response carries the trace_id and a generic message...  [generic_5xx] · proposed · no test
      Because of
        every API response body is {data, error, trace_id}        [api_envelope]
        passwords, tokens, and card data never reach logs         [no_secret_logs]
      Marked at
        errors.py:8-9                                             backend/app/core
      Open: 1 for you, 3 for the agent
  Rules that name no reason (17)
```

  A decision other rules exist because of is shown by how many rules sit under it, then its words (the side bar cuts a long row at its end), with how many of them are proposed, have code changed, a doubt or no test; a decision that itself names a reason sits under that one. A rule under two decisions is under each. **Rules that name no reason** holds the rest. When no rule names a reason yet, the view lists the rules by file and says so.

  A rule is shown by its words; its slug and its states in words are the description: proposed, code changed, doubt, no test (or "1/2 tested"), and nothing when it is agreed and tested. A decision other rules exist because of says its own state and open items first ("this one proposed, open: 1 for you"), with its state's icon, then the counts of the rules under it. A rule with a doubt has a **Doubts** row, each note under it opening its line beside the rule. Its icon is its worst state's: a question mark (proposed), a warning (code changed), an open comment (doubt), a beaker (no test), a check (agreed). Under it: **Because of** (each decision it names; a click shows that decision in the tree), **Marked at** (each marker; a click opens the marker and the lines it governs, highlighted, with the rule beside it), **Tests** (each case by its words, with the test that proves it or "no test"; a click opens the case and its test) and, when something is open on it, **Open: n for you, n for the agent** (a click shows the rule in the Worklist). A click on a rule opens its PAL block and its first marker.

  The view lists every intent once, by source and code file, each by its slug (the name its markers carry; its words are its tooltip and one click away in PAL). **Show Only Open Rules** (the filter icon) keeps the rules with something open or a state other than agreed; **Show All Rules** goes back. **Follow the Cursor's Rule** (the target icon, on at first) turns the tree to the intent your cursor is on, in a PAL file (anywhere in its block) or in code (a marker, a test tag, or a line the marker governs): the intent with its own rows, then **Serves** (the intents its `^^` line names and the ones those serve) and **Served by** (the intents that name it and the ones that serve those, to any depth), each by code file and each row an intent's slug. Both sections start collapsed; set **`pal.intents.openSections`** to `true` to have them and their files open. **Expand All** / **Collapse All** in the toolbar is one button that toggles: every row open, or every row collapsed, from then on (kept for the workspace), in the Worklist and in Decisions alike. A row that holds something for you has the Worklist's person icon; a file, and the intent itself, start with the number of such rows under them, "(3)", and Served by says how many wait in all. Only a move you make with the mouse or the keyboard turns the tree: a row that opens a place moves the cursor too and changes nothing. Off an intent the tree stays where it was. **Show Whole Project** (the tree icon) goes back to every intent. The choices are kept for the workspace. The view loads when you first show it, after a save and when the PAL record changes; never while it is hidden.

- **Notes** in the PAL side bar, below Decisions: every `pal-note:` comment a session left in the code, from your saved files, the ones that matter most first:

```text
Notes                                                             3 notes
  Security (1)
    Emails are compared after trimming.                           register.py:28
  Doubts (1)
    Is a timeout the same error too?                              An existing email gets the same error... · register.py:13
  By tag
    cleanup (1)
    doubt (1)
    email (1)
    errors (2)
```

  **Vulnerabilities** (notes whose author verified an issue) and **Security** come first, open, with a shield icon; **Doubts** next, each with the words of the rule it sits beside. **By tag** lists each tag with its count, and every note under each tag it has. A note is shown by its text, with its file and line; its tooltip gives its tags, its category and, for a doubt, the rule; a doubt beside a rule has **Show in Decisions** on its row. A click opens the note and the statement below it, highlighted. The category is the author's: PAL reports it and does not check it. The view sits below Decisions, the smallest of the three when the side bar first opens; it loads when it is first shown and after a save, never while it is hidden or collapsed. A rule with a doubt names the doubt in its Decisions tooltip, and PAL Here's **Notes** lists those in the routine under the cursor; both use this view's list.

- **Show in Decisions.** Right-click a `pal-intent:` marker, a `pal-proof:` tag, or a rule's `!!` or `^^` line in PAL, and choose **Show in Decisions**, or choose it on a rule's row in the Worklist: the rule is selected in the Decisions view, expanded, under its first decision.
- **PAL Here** in the Explorer, beside Outline and Timeline: what bears on the line under the cursor, each line a link. Open it once (it starts collapsed); VS Code remembers it.

```text
PAL Here                                                          register
  Where
    register                                                      register.py:7-19
    PAL: routine register(email, password) -> Session             register.pal:1
  Rules here (8)
    An existing email gets the same error as an invalid email.    [same_error] · on this line · proposed
    Supabase is the only user store and identity provider         [use_supabase] · in this routine · proposed · no test
    Whole project (3)
    Whole backend (3)
  Open here (1)
    Helper changed · normalize_email                              for you
  Used by (1)
    post_register                                                 routes.py:8
  Relies on (3)
    normalize_email                                               called at register.py:8 · [email_normalized]
  Flows (2)
```

  **Where** names the routine and its PAL, or says there is no PAL for it, or that no marker covers this line. **Rules here** lists the rules on this line first, then the routine's, then its class's, each by its words with the same rows as in Decisions; the rules written for the whole file, source or project wait under one row each. **Open here** lists the Worklist rows in this routine, with whose they are (a click shows the row in the Worklist). **Refuses without a rule** lists the places the code refuses and no rule's marker covers: a rule to map, or a check of no business weight. **Used by** and **Relies on** list the direct callers and the code it calls, with the rules marked there; **Flows** the PAL flows this routine is a stage of and its own stages; **Notes** the notes left in it, security first, from the Notes view's list (no request of its own). On a line of a PAL file it shows the rule written there and its routine. A file PAL does not map shows one line saying so.

  It asks only while it is shown, after the cursor rests for 400 ms, and only when the cursor has left the lines its last answer speaks for, or you saved since: in a routine with markers, the marker's span the cursor was in, or that one line when no marker covers it (whether a line is covered is PAL's word for that line); in any other routine, the whole routine. A file with unsaved changes is answered from the last save, and the view says so. **Stop Following the Cursor** (the pin in its toolbar) keeps what it shows until you choose **Follow the Cursor**. PAL Here opens short at the bottom of the Explorer; drag its title bar up to make it taller, and VS Code keeps the size.
- **A line above each marker and rule (CodeLens).** Above a `pal-intent:` marker: its rule's tests and its state when it is not agreed (`2/2 tests · proposed`), and the rule's words too when the marker's own comment does not already carry them (`An existing email gets the same error as an invalid email. · 2/2 tests`); a click shows the rule in Decisions. Above a `pal-proof:` tag: the rule and the case it proves; a click opens the case. In PAL, above a rule: where it is marked, its tests and state; a click opens its marker. Line 1 of a PAL file names the code file it covers and its number of rules. The words follow your typing; the states are the last save's. Set **`pal.codeLens`** to `false` to hide them.
- **Names coloured by what they are and whether they are held.** In a PAL file and in the `pal-intent:` and `pal-proof:` comments of code, each name has its kind's colour: an intent (`!! [name]`, a marker), an intent it serves (`^^ [name]`), a proof case (`?? [name]`, a test's tag). While the project does not hold what a name promises, it has another colour and a dotted underline: an intent no marker places in code (one that other intents serve needs none), a served name no intent has, a case with no tagged test, a marker or tag that names nothing in PAL. The hover says which. The states are the last save's. The six colours are `pal.slug.intent`, `pal.slug.serves`, `pal.slug.case` and each with `Missing`, under `workbench.colorCustomizations`; set **`pal.slugColors`** to `false` to turn them off.
- **Outline for PAL files.** A PAL file's routines, its rules by their words and their cases, and its flows show in Outline, in the breadcrumbs and in Go to Symbol in File. Code files keep their own language's Outline.
- **Views of the project, beside the code.** **PAL: Open View…** (the graph icon on the Worklist and Decisions toolbars, or the command palette) lists the views your `pal-cli` lists (`pal-cli survey --view`: the codebase by its parts, the intents by what they serve, the flow of one request, what stands before each entry, what a change reaches, where the map ends), so a newer `pal-cli`'s views appear with no new extension. Then it asks for the view's target, in `pal-cli`'s words, offering the intent under the cursor, or the file (and line, for flow and impact) under the cursor; empty is the whole workspace where a view allows it. The panel shows the page `pal-cli survey --view <name> [target] --format html` prints, byte for byte, so the editor draws nothing of its own: an outline, a picture of what you selected, and its details with every state in words as well as colour. Only the page's content security policy differs: its own inline style and script run, under a nonce, and nothing is loaded from anywhere. **open in the editor** beside a place opens the file at that line beside the panel; **Show in Decisions** on an intent selects it in Decisions. One panel per view and target; asking again shows it. After a save or a change to the PAL record the panel runs its command again (the views read saved files, like the Worklist) and, when the page changed, comes back on what you had selected if it is still there. It follows the editor's theme: light, dark and high contrast. When `pal-cli` refuses (a line in no routine, an unknown target), its words are shown with a button that copies the command it suggests; a `pal-cli` too old to have views gives the build-mismatch message and opens nothing.

## The actions

| Action | Where | What it does |
| --- | --- | --- |
| **Record: Still as the Rule Says** | checkmark on a row for you whose code changed, on its rule's row for all of them, or on a changed place (grouped by changed code) for every rule under it | Opens the row, then shows the rule's words, what changed and where, and exactly the items the answer closes, each by its rule's words and place (at most ten; the PAL output lists them all). **Record** saves your answer that the code still does what the rule says (`pal-cli review resolve <scope> --select <id> --disposition preserved`; for a changed place, one command with every rule's item), and those rows leave the Worklist; the message says the command's first line and the PAL output has what it closed. Nothing is saved on **Cancel**, with unsaved project files, or when the item changed since the Worklist loaded |
| **Copy for Agent: Put It Back** | reply icon on the same rows | When the code no longer does what the rule says: copies a brief for your agent with the rule's words, the changed place, and the check to run once the code is put back. Nothing is saved |
| **PAL: Approve Decision Wording** | checkmark on a decision wording row, on a rule's row that holds one (right-click), or the view toolbar | Shows the exact wording and records your agreement only after you confirm. From a row, the row's scope is filled in. Where no wording waits, it says so |
| **Group by Changed Code** / **Group by Rule** | view toolbar | Lists For you by the changed code the rules reach, or by rule |
| **Run Next Step** | play icon on a rule's row | Runs the row's next PAL command, such as `pal-cli review '!csv_formula' --details`, in a terminal named PAL |
| **Copy for Agent** | copy icon on a rule's row | Copies a short brief for your agent: the decision, what changed, the affected code with line ranges, and the command to continue |
| **Show in Decisions** | right-click a marker, a proof tag, or a rule's `!!` or `^^` line; a rule's row in the Worklist (right-click) | Selects the rule in the Decisions view |
| **Show Only Open Rules** / **Show All Rules**, **Follow the Cursor's Rule** / **Show Whole Project** | Decisions toolbar | All rules or only those with something open; the cursor's intent with what it serves and what serves it, or every intent by file |
| **Stop Following the Cursor** / **Follow the Cursor** | PAL Here toolbar | Keeps what PAL Here shows while you move, or follows the cursor again |
| **PAL: Verify Scope** | command palette | Checks that the saved code honours PAL and lists the tagged tests to run |
| **PAL: Capture PAL from Markers** | command palette | Previews the PAL that the markers in the active file determine, and writes that exact preview when you confirm |
| **PAL: Open View…** | graph icon on the Worklist and Decisions toolbars; command palette | Picks one of the views `pal-cli` lists, asks for its target (offered from the cursor) and opens it in a panel beside the code |
| **Show Flow From Here** | right-click in a code file; command palette | Opens the flow view from the entry or routine under the cursor (`path:line`): what runs first, the handler, its calls in order, the intents on the way |
| **Show Impact Of This** | right-click in a code file; command palette | Opens the impact view of the definition under the cursor (`path:line`): its callers up to the entries, the intents it reaches, the tests that reach it |
| **Show What Changing It Reopens** | right-click a rule's row in Decisions, a marker, a proof tag or a rule's line; command palette on such a line | Opens the intents view on that rule (what it serves, what serves it, its code) with what a change to its words would reopen coloured: red for it, yellow for what must be looked at, each row with its reason |

**PAL: Refresh Worklist**, **PAL: Refresh Decisions**, **PAL: Refresh Notes** and **PAL: Refresh PAL Here** reload their views. They also refresh on their own after saves, and all but Notes when the PAL record changes. **PAL: Show Output** opens the PAL output: both builds' identities, each command the extension ran and what it answered.

When PAL cannot save your answer, it says why in its own words. Most often the rule's tests have no current pass: **Run the Tests** on that message runs the check it names in the PAL terminal; when it passes, record again. A helper several rules call is one answer: recording it under one rule closes its rows under the others too, listed under "Also closed, because the same routine is recorded once". A rule marked inside that helper was yours only for the change you answered: it is listed under "Then the agent's to check" and moves to The agent closes.

Your agent's routine items close when its check passes (`pal-cli verify <scope>`). The **For you** group is what is left for you, and you record it here; the agent records its own answers (fixed, or referred to you) in its terminal. For a pull-request comparison, run `pal-cli audit --base <ref>` in a terminal.

## Development

- To work on it: `npm install`, then `npm test`.
- `./install-local.sh` builds `pal-0.0.0.vsix` here once and installs it into every editor it finds: VS Code and Cursor, on the `PATH` or in `/Applications`. It prints, per editor, installed or not found. Set `VSCODE_BIN` to one or more editor CLIs, separated by colons, to choose them yourself. Then run **Developer: Reload Window** in each open editor window. (`npm run package -w pal` only builds the `.vsix`.)
- The extension and `pal-cli` agree on one protocol number, given by the language server when it starts. A change to a `pal/*` request, or to a JSON field the extension reads, raises it on both sides.
- `npm test -w pal` runs the unit tests with `node --test`, then the functional tests in VS Code through `@vscode/test-electron`, on the test fixture project copied to a temporary directory without Git. `node dist/test/e2e/run.js --editor <executable>` runs them in another VS Code-based editor; `--scenes <dir>` captures screenshots on macOS. `--project <copy> --walk <walk.json> --scenes <dir>` walks every view on a real project instead and captures each (the walk file names the places to show, and the walk writes notes, reasons and records in the project, so pass a disposable copy); `--theme light` captures in the light theme and `--cli <path>` starts another `pal-cli`.
- Layout: `src/` holds the extension, `syntaxes/` the grammars, `test/unit/` and `test/e2e/` the tests, and `scripts/` the bundling and packaging. esbuild bundles the extension into `dist/extension.cjs`, so the `.vsix` needs no `node_modules`.
