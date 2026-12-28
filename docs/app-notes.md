# App notes

Things Vaughn finds while trying the app, sorted by where they are. New notes go in the right section, not at the end. A ticked box is built.

- **Decided**: ready to build.
- **Idea**: needs a decision first.

## Look

- [x] **More space around labels** (Decided, 2026-12-26). Small labels such as "needed by this board" sit too tight against the text before them. Give every one the same clear gap, in one place in the styles, and check the other spots where a label, a button or small text touches what is next to it.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

## Menus

- [x] **One forces entry in the Controller menu** (Decided, 2026-12-26). Replace Forces enabled, Force list... and Remove all forces with one entry, "Forces...", that opens the Forces page. That page already does all three.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

## Boards

- [x] **A form to make or edit a board** (Idea, 2026-12-26). Add board and Edit board use the same form, so nobody has to work in JSON. Raw JSON stays available for anyone who wants it.
  - Now: both are a box of JSON.
  - Suggestion: one window with two views, Form and JSON, of the same definition. Pasting JSON from an AI fills in the form, so it can be checked by eye. The form holds the name and chip, the network, the pins as a table (GPIO, name, in or out, invert, pull, note), the light, the I2C wires, and the libraries it needs. Build settings are tucked away under Advanced.
  - To decide: does a new board start empty, or from a list of common chips with the usual pins already filled in?
  - Wait for the board pins and light work (docs/board-pins-and-light-ticket.md): it changes what a definition holds.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

- [x] **Board page text below the buttons** (Decided, 2026-12-26). In Controller Properties, Board, the text that starts "A board is a definition" runs on from the last button. Put it in its own paragraph under the buttons.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

## Libraries

- [x] **Library folder moves to Preferences** (Decided, 2026-12-26). The Library Manager page shows the folder that a library's C++ is written into, with an Open folder button. Take it off that page and put it in File, Preferences: the path and the button, without the explanation.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

## Download

- [x] **Say the first download takes longer** (Decided, 2026-12-26). The install question ends with "The first build takes a few minutes, later ones less." Replace that sentence with "The first download takes a little longer." Same wording anywhere else the app says it.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.

- [x] **Say when the board needs its BOOT button** (Decided, 2026-12-26). Some boards only take new firmware when BOOT is held. When that fails the app now says "The firmware build or upload failed (exit 1). The reason is in the Firmware log", and after a good upload it can wait up to about 2 minutes for a board that has to be unplugged first.
  - Upload failed: the upload tool says "Failed to connect" when it finds the port but the board is not in upload mode. Show that as steps, with a Try again button: "Hold BOOT, tap RESET, let go of BOOT, then press Try again. No RESET button: unplug the board, hold BOOT while you plug it back in."
  - Upload worked, board silent: a board put in upload mode by hand can stay in it. After about 10 seconds without an answer, say "Press RESET, or unplug the board and plug it back in", keep watching, and carry on by itself when the board answers. Always show Cancel.
  - Remember that a board needed this, so the next upload says it first.
  - Check with the real board: the exact words the upload tool prints, and whether RESET is enough or it has to be unplugged.
  - Built. Tried on the real board: the steps came up on a real failed upload, and came first the next time. That board has no RESET button, so the steps start with unplugging.

- [x] **Online follows the port that is picked** (Decided, 2026-12-26). With USB picked, Online mode still does everything over the network: Download, live values, forces and setting a value all go to the saved address (espladder.local).
  - Rule: whatever is picked beside Download is used for everything, in every mode. The app never switches to WiFi by itself.
  - The board can already take a program, start, stop and give its details over USB. It cannot yet send live values, take forces or a set value, or load a change while keeping its values over USB. That needs new firmware, so each board has to be updated once.
  - Until a board has that firmware: with USB picked, Online says "Online needs WiFi on this board, or newer firmware" instead of trying espladder.local.
  - Built. Tried on the real board: Download, live values, forces, trends, the project copy and a download that keeps its values all work over the cable. Firmware 0.6.0.

## Console

- [x] **Errors go away once they are fixed** (Decided, 2026-12-26). The Console and the count in the status bar show only errors that are still true.
  - Now there are two kinds of line. Problems in the program (a missing pin, a wrong tag) are checked again after every change and already go away. Everything else (a failed download, a build error, a chip that stopped answering, and copies of program errors made by Download) is a log line, and it stays and is counted until Clear.
  - How: give each kind of problem a name, and clear its line when the same thing next works.
    - Download, build or upload failed: cleared when the next Download starts.
    - Program errors copied by Download: not copied at all, the live ones are already shown.
    - Board not reachable, wrong firmware: cleared when the board answers, or runs the right firmware.
    - "IO1 is not answering": cleared by "IO1 is back".
    - A library could not be added or saved: cleared when it is.
  - An error with no clear "fixed" moment stops counting as an error when the next action works, and stays as a plain grey log line.
  - Built on `usb-everywhere`, tests pass. Not looked at on screen yet.
