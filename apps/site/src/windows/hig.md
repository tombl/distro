# Lowland human interface guidelines

**Keep the thing a person is working on in sight.** A command can give it
a richer form. The person should still be able to recognise it, point to
it and take it back to the shell.

Suppose you sort a table by distance. The fourth row now comes from line
3 of the file. You want to know whether the commas in that record were
quoted correctly. Select the row and choose **Source**. The original record
is already in view, marked in the same colour. Choose **Table** and you
are back at the same row, with the same sort order.

That round trip is the design test. A beautiful table that loses your place
on the way back still needs work.

## Begin with a task

Before adding controls, write down what someone brings to the tool, the
decision they need to make and what they take away. Try the ordinary case
with real data. Then try the awkward case that sent them looking for a
graphical tool in the first place.

| Tool | What someone needs to know | What the interface should do |
| --- | --- | --- |
| Terminal | Did that command finish? | Keep the prompt and output in their original order. Leave the surface to the program. |
| Preview | Which line produced this value? | Keep the original address through sorting and changes of view. |
| Edit | Can I leave without losing this work? | Show the save state beside Save. Keep the draft if the file changed on disk. |
| Processes | What’s keeping the machine busy? | Sort CPU usage highest first. Keep the query and selected process through each refresh. |
| Files | Which file was I working on? | Keep it selected when returning from Edit and reread the directory. |
| Pick | What will the next command receive? | Highlight the matches in the original record. Send that record to stdout on Enter. |
| Plot | What happened at this sample? | Show each value at the same x position. Keep a pinned sample still as new data arrives. |

A new app earns its place when seeing or manipulating the material makes
a task easier. Keep the command useful in a pipeline. Respect the caller’s
directory and exit status. A viewer can finish without writing anything.

## Give things stable identities

**Name the material.** Use the filename, process or task as the pane title.
Let the parent supply the frame, title and close control. A viewer inside
another app needs no second title bar. A pipe with no better name can say
“Standard input”.

**Keep an address.** Display a line number, path or process ID that also
works outside the app. Let a person act on it where that helps. Edit’s
line and column readout opens Go to Line. A table’s first column shows
source lines, so a record still points to the same text after sorting.

**Keep selection, focus and hover distinct.** Selection says which object
an action concerns. Focus says where the next key goes. Hover only points.
A row can remain selected while the filter has keyboard focus. A new
query that excludes that row clears the selection. Never quietly transfer
an action to the next row. In a live list, identify objects by their keys
before allowing actions on them.

**Respect text.** Dragging across a cell should select text for copying.
Clicking a row can select the record. Make the row number a keyboard stop
and use Up and Down to move between records. A list of a thousand rows
should take one Tab press to cross.

## Make focus a round trip

The ring encloses whatever will receive the next key. A ring around a
button belongs to that button. A ring around the whole pane means the
title has focus. Keep the same two-pixel accent outline in both cases.
Leave one pixel of air where controls have room. Draw inside flush table
cells and joined buttons so the next control cannot obscure the ring.

Use native buttons, fields and links in reading order. Let Tab and
Shift+Tab cross the app in both directions. Skip disabled controls and
keep hidden content and hover previews out of the focus order. In long
tables, use one stop for the rows and arrow keys to move between them.
A refresh must preserve the focused control whenever it still exists.

If Tab edits text or completes a shell command, offer Escape then Tab
to resume browser navigation. Preserve the normal meaning of Escape.
When someone returns from the title with Enter, put them back at the
work surface with the caret, selection and scroll position intact.
Keep the document interactive. A temporary field or choice belongs at the
point of action. Escape returns to the original control. Clicking elsewhere
should put focus where the person clicked. Test both paths with the keyboard.

## Match the interruption to the decision

A rename changes one label. Put the field on that label. Closing a
modified file needs a decision about that file. Put the choices in its
save bar, with the text still readable and editable. Closing several
panes concerns the workspace and belongs in its strip.

A command picker can temporarily cover other content. Let a click back
in the document dismiss it and take effect on the first click. Reserve
a modal interaction for a decision that makes continuing anywhere in
the affected surface unsafe or impossible. If that happens, use the
browser’s native `<dialog>` with an explicit way back.

## Make the next action apparent

Choose the control by what will happen. A person should be able to predict
the result before clicking.

| Intention | Use | Example |
| --- | --- | --- |
| Perform an action | A button with a verb | Find |
| Commit work | One strong button, last in the group | Save |
| Choose one representation | Adjacent, named alternatives with one visibly current | Table / Source |
| Set an independent option | A stable label with a pressed state | Fit |
| Narrow a collection | A search field above the results | Filter choices |
| Change order | The column heading itself, with direction beside its label | Distance ↑ |
| Inspect or change a value | The value in its usual place, with a visible affordance | Ln 32, Col 8 ⌄ |

Keep the most frequent action in reach. Put specialised actions beside
the material they affect. A shortcut accelerates a visible action. It
should never be necessary to hover over empty space to discover one.

Use familiar browser behaviour for text, links and fields. Give
each control an accessible name that stays the same when its state changes.
Use the platform modifier for shortcuts. Single letters such as Preview’s
`q` belong to the reading surface and must leave text entry alone.

The [command palette](readme.md#commands-follow-focus) follows the keyboard
from the innermost control out to its containing views. Name the action
with a verb. The palette supplies the document title. Keep the primary
action in the app, and let its command use the same handler and availability.
A shortcut hint should describe a key the app already accepts.
Keep occasional actions such as showing hidden files in the palette. Name
the next action for a toggle, such as “Hide hidden files”. Leave a way
back in view when a command changes how the app operates. For example,
pausing Processes reveals a Resume button.

Keep a filter above its results. Keep commands below the work, with
temporary input such as Find or Go to Line directly above the command
that opened it. On a save prompt, separate Discard from Cancel and Save.
Give Cancel initial focus and keep Save on the right.

Show the path the palette follows. From the keyboard it reads outwards from
the focused element, through every document that embeds it, to the workspace
and its applications. The menu button belongs to the workspace, so it reads
the same path inwards. Commands on one element keep the order the app gave
them, and applications are alphabetical. Typing ranks by match, with ties in
path order.

### Who owns a key

| Keys | Owner |
| --- | --- |
| Plain keys, **Ctrl**, **Alt** and **⌘** | The focused app. A terminal passes them to its program. |
| **Ctrl+Shift** and a listed key | The workspace, whatever has focus |
| Any other **Ctrl+Shift** chord | The focused app, such as copy and paste in a terminal |
| Plain keys while a pane title has the focus ring | The workspace |

The workspace claims few chords, so that they always mean the same thing.
**Ctrl+Shift+.** moves the ring to the pane title. From there the arrows
choose a pane and Page Up and Page Down a workspace. Hold Shift to take the
pane along. Space maximises, Delete
closes, and Enter or Escape goes back to work. Give a common action its own
chord and leave the rest to the title and the palette.

An installed window also delivers the chords a browser tab keeps for itself:
**Ctrl+Shift+T**, **Ctrl+Shift+W** and **Ctrl+Tab**. Never make one of those
the only route. A plain page that doesn’t use [window.ts](window.ts) can’t
pass a chord on. Tab out to its title instead.

## Context menus

A context menu answers “what can I do to this?” The palette answers “what
can I do from here?” Use the same command objects for both. The menu belongs
to the document containing the object. Keep it short enough to fit in a
pane and leave a keyboard or visible route to every action.

The target supplies the noun. Say **Rename**, **Close** or **Edit** in a
menu. Keep a destination when it changes the result (**Move to new workspace**).
Use `menuLabel` when the palette needs more context, such as **Edit notes.txt**.
Inline edits need no ellipsis.

| Target | Offer |
| --- | --- |
| Workspace tab | Rename or close that workspace, even if another is active |
| Pane title | Maximise or restore, move out of a split, close that pane |
| Files entry | Open in the default application, edit, rename, download or delete where applicable |
| Multiple files | Offer only actions on the entire selection. Right-clicking outside it addresses that one item. |
| Empty directory space | Create or import, start a shell here, refresh or change hidden-file visibility |
| Process | Show details, or end a process that allows it |
| Table heading | Choose a sort direction or clear the current sort |
| Plot | Move to the first or latest sample, minimum or maximum |

The tab count is a picker for panes. Keep the list of destinations separate
from actions on a single pane. Avoid an app-wide menu on a document.
Leave text, links, images, editable fields and the terminal to the browser
or the running program. Never require a long press on touch screens.

- Target the object under the pointer. Keep the current selection and
  preview intact until the user chooses an action. For Shift+F10 or the
  Menu key, use the focused control or its active row.
- Open beside the pointer or the keyboard target. A stationary release
  leaves the menu open. Dragging onto a command and releasing selects it
  on platforms that deliver the press before release.
- Use the arrows, Home, End or a name prefix to navigate. Enter chooses.
  Escape returns to the invoking control. An outside press dismisses and
  goes to its target, including when that target is in another frame.

## Arrange by reading order

The top establishes context. The bottom reports the current activity.
Imagine pressing Escape to leave a task. The directory, column headings
and filter should still make sense. A selection count or a question about
discarding changes should give way to the ordinary status. Keep a direct
edit on the object itself, such as a filename in a row.

1. Start with the content. Keep column headings in view. Give a search
   field permanent space when typing is the first step, as in Pick, or
   when someone needs to follow a process through repeated updates.
   In a CSV the first thing to see is the data.
2. Give the remaining space to the work. One element owns scrolling in
   each direction. CodeMirror and xterm already provide their own.
3. Reuse the bottom bar as the task changes. Put the current state on
   the left and actions that apply to it on the right. In Files the same
   space can show an item count, a selection count or a deletion question.
   Reserve one control's height even for text alone, so neighbouring
   panes line up and controls can appear without shifting the document.
   Keep related actions together when the bar wraps.

Use only the rows the task calls for. Terminal has neither a filter nor a
command bar, and shows a search bar only while searching. In a narrow pane, let the status take a separate line before
removing essential information. Keep alternative views in the same place
across switches. Measure against the pane, including a narrow desktop split.

## Make changes easy to follow

- **Opening.** Show useful content as soon as it is stable. A live pipe can
  be read while data arrives. A document with a known layout can reserve
  its gutter before the first line appears.
- **Switching.** Keep the old view visible until the next one is measured.
  Preserve each view’s scroll position. An explicit selection can give
  the destination a more useful starting point.
- **Waiting.** Acknowledge the action at its control. Give the document
  the same space before and after the response. Use motion only when it
  explains where something went. A change of representation can be instant.
- **Nothing found.** Keep the query editable.
  Distinguish an empty file, a filter with no matches and a failed read.
- **Writing.** Confirm a save only after the guest accepts the bytes.
  If more text arrived during the save, the new draft is still unsaved.
- **Changing a name.** Replace the row or tab label with an input.
  Select the stem of a filename and leave the extension intact. Enter
  commits. Escape and blur cancel. Keep a rejected name editable and
  report the reason in the current pane. Start new items beside the list.
- **Destructive actions.** Keep the subject visible. Temporarily replace
  the nearest bar with a short question and named choices. Focus Cancel.
  Recheck the target before acting. Leaving the controls cancels the
  action, so a user can go straight back to editing. Files, Processes
  and Edit share [the inline controls](lib/inline.ts).
- **Live lists.** Keep selection and keyboard focus on the same item
  through refreshes. Let the user pause. If the item disappears, close
  its details and say what happened. Never select its new neighbour for them.
- **Leaving.** Prefer a reversible change. Where discarding work is final,
  name the file and offer Cancel, Discard and Save. Escape cancels. On
  failure, preserve the draft and explain what happened in the pane.

## Give the tools a shape

**Follow focus.** The selected workspace and its focused title share
the lightest chrome in the strip. Keep their icons and labels on the
same baseline as focus moves. A title is one continuous drag target
up to its controls. Keep it visible when a pane is maximised so the
restore button stays where the maximise button was.

Use one accent family throughout a session, blue in light mode and
yellow in dark mode. Give the current line a light wash across the
gutter and the text. Use a stronger tone for selected text. Each app
reads the system colour scheme and uses the same local CSS tokens.

**Keep paper for the work.** Titles and controls sit on the same silver
surface. A terminal needs no frame inside its pane. In a table, divide
the headings where the sort targets meet. Alternate the paper tone to
help the eye across a wide row. Keep the same mark for the
selected record and carry it into Source.

**Show what gives under a finger.** Give a command a fine edge and a
slight change of light across its face. A field is a cutout showing the
paper underneath. Join mutually exclusive buttons along a single seam
and reverse the selected one. Status text has no edge.

- Use system UI for controls and prose. Set chrome at 13 px with an 18 px
  line, reading text at 14–16 px, and source at 14 px with generous leading.
  Use fixed-width type when the spacing itself is information.
- Give changing figures tabular widths. Align comparable numbers by their
  least significant edge. Reserve space for sort marks so headings stay put.
- Use the accent for the current object. Reinforce it through position,
  a line address or a weight change. Use an outline for keyboard focus,
  a pressed state for an option and words for errors. Colour has a second signal.
- Leave 12 px at a content edge. Leave 5 px vertically and 6 px horizontally around commands.
  In a rounded corner, subtract the inset from the outer radius. A 5 px
  button fits a 10 px pane at 5 px and a 9 px tab at 4 px. The normal
  control height is 26 px. Increase both height and horizontal padding
  on touch screens. Keep the full label within the hit area.
- Use Phosphor Regular at 16 px for recognisable controls such as Find,
  Refresh and Close. Increase the hit area on touch screens. Keep words
  for decisions such as Save, Discard and Choose. Give every icon button
  an accessible name and use the same words in its tooltip.
- Check optical alignment at actual size. A centred arrow with too much
  surrounding space can appear to belong to the next column.

## Build a small app

[theme.css](theme.css) is ordinary CSS. Serve
it locally or include it in the app at build time. A minimal document needs
only the parts it uses.

```html
<body class="app">
  <header class="bar">
    <input class="grow" type="search" aria-label="Filter files" placeholder="Filter">
  </header>
  <main>…</main>
  <footer class="bar">
    <span class="grow">3 selected</span>
    <button>Reveal</button>
    <button class="primary">Open</button>
  </footer>
</body>
```

Group commands in `.commands` to keep them together when a long status
needs a separate row. Use `.choice` around mutually exclusive buttons and
update `aria-pressed` on both. Use the same attribute for a toggle such as Fit.
Use `.scroll` for a nested results area. Apply [`.rows`](lib/rows.css) to
a listbox or a table. Rows share their spacing, stripe, selection and
focus ring. Use native table cells for data with [column headings](lib/table.css).
Keep styles specific to the content nearby, as in [Source](lib/source.css).

### Choosing items

Use [`listbox`](lib/listbox.ts) for a list of choices. Give it a unique
ID, an accessible name and one stop in the tab order.

```html
<div class="scroll rows" id="documents" role="listbox" tabindex="0"
     aria-label="Documents" aria-multiselectable="true"></div>
```

```ts
import { listbox } from "./lib/listbox.js";

const documents = listbox<string>(document.getElementById("documents")!, {
  label: path => path,
  activate: path => openDocument(path),
});
documents.set(["draft.md", "notes.txt"]);
```

Files uses this control to keep the keyboard cursor separate from the
selection. Shift extends a range. Ctrl or Command toggles an item.
A modifier click never opens a file. Read `documents.current` for the focused
item and `documents.selected` for the items marked by the user.
When dragging, `group(index)`
returns the selected indices if the drag started on the selection,
or just the dragged index otherwise.

Omit `aria-multiselectable` for a single choice. Pick supplies its text
input as the focus owner and a virtual row container for long results.
Use `set(results, 0)` when the first match should be ready for Enter.
Each app decides what opening an item does.

## Review the round trip

Try the app at 320 CSS pixels and in a wide split. Use a keyboard alone,
then touch. Switch colour schemes with a query and selection active. Try
a long filename, an empty result and a slow guest. Interrupt a write.
Return to the shell and check the result there. If an action is hard to
explain, try removing a step before adding another label.

## Design references

The [1992 Macintosh guidelines](https://www.vintageapple.org/inside_r/pdf/Human_Interface_Guidelines_1992.pdf#page=29)
are useful for direct manipulation and feedback. Andersson’s accounts of
[Spotify](https://rsms.me/work/spotify/) and [Figma](https://rsms.me/work/figma/)
show how primary actions can stay visible in a dense tool, and how useful
new actions can follow a selection. [Inter](https://rsms.me/inter/) is a
reference for small text and figures. [Playbit OS](https://legacy.playbit.app/os/),
[the runtime](https://playbit.app/) and [Garden](https://playbit.garden/)
are useful studies of how close a working program can sit to its source.
