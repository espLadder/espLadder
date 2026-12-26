# App notes

Things Vaughn finds while trying the app, sorted by where they are. New notes go in the right section, not at the end. Nothing here is built yet unless its box is ticked.

- **Decided**: ready to build.
- **Idea**: needs a decision first.

## Menus

- [ ] **One forces entry in the Controller menu** (Decided, 2026-12-26). Replace Forces enabled, Force list... and Remove all forces with one entry, "Forces...", that opens the Forces page. That page already does all three.

## Boards

- [ ] **A form to make or edit a board** (Idea, 2026-12-26). Add board and Edit board use the same form, so nobody has to work in JSON. Raw JSON stays available for anyone who wants it.
  - Now: both are a box of JSON.
  - Suggestion: one window with two views, Form and JSON, of the same definition. Pasting JSON from an AI fills in the form, so it can be checked by eye. The form holds the name and chip, the network, the pins as a table (GPIO, name, in or out, invert, pull, note), the light, the I2C wires, and the libraries it needs. Build settings are tucked away under Advanced.
  - To decide: does a new board start empty, or from a list of common chips with the usual pins already filled in?
  - Wait for the board pins and light work (docs/board-pins-and-light-ticket.md): it changes what a definition holds.

- [ ] **Board page text below the buttons** (Decided, 2026-12-26). In Controller Properties, Board, the text that starts "A board is a definition" runs on from the last button. Put it in its own paragraph under the buttons.

## Download

- [ ] **Say the first download takes longer** (Decided, 2026-12-26). The install question ends with "The first build takes a few minutes, later ones less." Replace that sentence with "The first download takes a little longer." Same wording anywhere else the app says it.

## Console

- [ ] **Errors go away once they are fixed** (Decided, 2026-12-26). The Console and the count in the status bar show only errors that are still true.
  - Now there are two kinds of line. Problems in the program (a missing pin, a wrong tag) are checked again after every change and already go away. Everything else (a failed download, a build error, a chip that stopped answering, and copies of program errors made by Download) is a log line, and it stays and is counted until Clear.
  - How: give each kind of problem a name, and clear its line when the same thing next works.
    - Download, build or upload failed: cleared when the next Download starts.
    - Program errors copied by Download: not copied at all, the live ones are already shown.
    - Board not reachable, wrong firmware: cleared when the board answers, or runs the right firmware.
    - "IO1 is not answering": cleared by "IO1 is back".
    - A library could not be added or saved: cleared when it is.
  - An error with no clear "fixed" moment stops counting as an error when the next action works, and stays as a plain grey log line.
