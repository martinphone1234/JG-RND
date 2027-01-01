# RND Editor (firmware v1.4)

> [!IMPORTANT]
> **This version is no longer supported.** It has been replaced by **[RNDomizer](https://github.com/martinphone1234/RNDomizer)**,
> where you will find the latest version, downloads and user manual. This note is only about this fork, not about the
> original JG-RND project by jgharding.

The MOC version of JG-RND: an unofficial patch librarian, editor and firmware patcher for the Cyma Forma & Bambounou
RND synth. It is a fork of
[JG-RND](https://github.com/jgharding/JG-RND) by jgharding, moved from firmware v1.3 to the official **v1.4**.

> **⚠️ Use at your own risk.** This is an unofficial hobby project, not supported by Cyma Forma or Bambounou. Flashing
> firmware can fail and leave your RND not working, may affect your warranty, and cannot be guaranteed to be reversible.
> The editor can change or delete data on your RND. There is no warranty, and the authors are not liable for any damage or
> loss. Read the full [disclaimer](DISCLAIMER.md) before you use the editor or install the firmware.

It needs Chrome, Edge or Opera on a computer (Web MIDI and WebUSB), or its own [Mac app](#mac-app). Safari and Firefox
do not work.

**Status:** editor patch 2 has been flashed to and checked on one physical RND, and passes the emulator tests. See
[What has been tested](#what-has-been-tested).

## What this version adds

JG-RND already gave the RND a patch library with tags and CSV export, reverb controls, exact rerolls, recall of edited
patches and a choice of which pattern types to generate. All of that is still here. New in this version:

| New | What you get |
| --- | --- |
| **Works with firmware v1.4** | The editor's extra controls on top of Cyma Forma's official v1.4, instead of v1.3. |
| **Save a pattern away from the computer** | Hold the RND's button for 5 seconds until it beeps. The pattern plays on and is stored on the RND, up to 99 of them. No computer needed. |
| **Your saved patterns come to you** | Connect the RND and they appear in their own FROM RND section, with the levels, key, tempo and other changes they had. The RND is then emptied, ready for more. |
| **Synth player** | Stop the pattern and play the RND's eight synths yourself, with the mouse, computer keys or a MIDI keyboard. |
| **Edit the synths** | Change the oscillators, filters, envelopes and LFOs of every synth, not only the ones the RND picked for you. |
| **Stay in key** | Play chromatically, or lock the keys to any root note and one of 20 scales. |
| **Knobs you can read** | Each value is written large inside its knob, with a pointer and a mark at the original position. Anything you changed turns amber. |
| **Presets** | Save your own synth sounds, put them on a track of the playing pattern, and export them to a file as a backup or for another computer. |
| **Original means original** | A patch plays exactly as it was generated unless you saved changes to it. Forgotten tweaks no longer creep in. |
| **More reliable recall** | A synth you changed on a track is always restored, with its own settings. A solo left on can no longer silence the next patch. |
| **You choose how the button works** | One tick box turns hold-to-save off, and the button behaves as on the official firmware again. The RND remembers it. |
| **Return to factory settings** | One button undoes the editor's changes to the RND and erases any patterns still saved on it. Your library in the editor stays. |
| **You supply the official firmware** | The editor patches your own copy and checks it before and after, so no Cyma Forma firmware is passed on. |

With nothing changed in the editor, the patched RND sounds the same as with official v1.4.

## Start the editor

The first time, install [Node.js](https://nodejs.org/) 24 or newer, then run this in the downloaded folder:

    npm ci
    npm run build

After that, on a Mac, double-click `Open RND Editor.command`. On Windows or Linux, run `npm run preview` and open the
address it shows. Always use the same address: the browser keeps your library per address. Plug in the RND and allow MIDI
access when the browser asks.

### Mac app

On a Mac with Apple silicon (M1 or newer) and macOS 13 or newer, the editor can also be an app of its own, without a
browser. Download the `.dmg` file from the [releases page](https://github.com/martinphone1234/JG-RND/releases/latest) and
open it. It has two items in it:

- **Install RND Editor** puts the app in the Applications folder. It shows the disclaimer first and asks for your Mac password.
- **Uninstall RND Editor** moves the app to the Trash. Your library and presets stay unless you choose to remove them too.
  It is also in the app's own menu, under RND Editor.

The app is not signed with an Apple certificate, so macOS blocks the downloaded installer the first time. If you want to
go ahead, close the message, open System Settings > Privacy & Security, scroll down and click Open Anyway. The same goes
for the uninstaller in the download; the one in the app's menu is not affected.

The app has its own library: move patches over with EXPORT PATCHES in the browser and IMPORT PATCHES in the app, and synth
player presets with EXPORT PRESETS and IMPORT PRESETS in the EDITOR menu. Do not use the app and the browser version at the
same time, as both would answer the RND.

To build the app yourself, run `npm ci` and then `npm run desktop:mac`. It needs Apple's command line tools
(`xcode-select --install`) and downloads Electron (115 MB). The result is in the `release` folder.

## Install the firmware

**Flashing is entirely at your own risk; see the [disclaimer](DISCLAIMER.md).**

The editor needs a small patch on top of the official firmware. No Cyma Forma firmware is included: you supply the
official file, and the editor checks it, patches it and checks the result before anything is written.

1. Export your library first if you already use JG-RND (EXPORT PATCHES).
2. Download [RNDsynth-v1.4.bin](https://updater.cymaforma.com/data/rnd-synth/RNDsynth-v1.4.bin) from Cyma Forma.
3. In the editor, click the EDITOR badge, then UPDATE FIRMWARE, and choose that file. It should say VERIFIED.
4. Hold the RND's BOOT button (on the edge of the board, opposite the connectors) while plugging it in. The power LED
   stays on and the tempo LED stays off.
5. Tick the box to accept the risk, click CONNECT, choose "DFU in FS Mode", and leave it plugged in until it finishes.
6. The status bar should then show `FIRMWARE: v1.4 + editor patch 2 (LATEST)`.

Keep the volume low the first time. **To go back**, repeat step 4 and use
[Cyma Forma's updater](https://updater.cymaforma.com/). The bootloader is in the chip's ROM, so an interrupted or bad
flash can be redone the same way.

## Save patterns on the RND itself

- **Hold the RND's button for 5 seconds** until it beeps: the playing pattern is saved on the RND and plays on. Let go
  sooner and you get a new pattern as usual. This also works without a computer.
- The next time the RND is connected, the editor moves the saved patterns into **FROM RND**, above the library, and then
  deletes them from the RND. If the browser cannot store one, it stays on the RND.
- The RND holds up to 99 patterns. When it is full, a single low beep says the pattern was not saved; nothing already
  saved is overwritten. Connecting the editor empties it.
- The arrow button on a FROM RND pattern moves it to the main library.
- To switch this off, click EDITOR and untick "Hold for 5 seconds to save". The button then starts a new pattern the
  moment it is pressed, as on official v1.4. The RND remembers the choice when unplugged.

RETURN TO FACTORY SETTINGS, in the same menu, undoes the editor's changes to the RND and erases the patterns still saved
on it. Your library stays. It does not remove the patch; see "To go back" above for that.

## Synth player

SYNTH PLAYER at the top stops the pattern and lets you play and edit the RND's eight synths with the mouse, computer keys
or another MIDI keyboard, over all notes or locked to a key and scale. Sounds can be saved as presets in the browser, or
put on a track of the pattern. START PATTERN brings the pattern back with its unsaved changes.

- Cyma Forma does not document these settings. Their names describe what each one was measured to do.
- One synth plays at a time.
- Envelope times depend on the track's role, so a sound can be shorter or longer on a track than in the player.
- Presets are stored in this browser only and are not part of EXPORT PATCHES. Sounds used in a saved patch are.

## What the patch adds to v1.4

With nothing changed in the editor, the patched firmware produces exactly the same sound as the official one. It adds:

- Any combination of loop, drone and jingle for new patches, remembered when unplugged (v1.4 alone: one type or all)
- The six reverb controls on MIDI channel 1, CC 85-90, plus a read-out of each patch's own values
- A true master reverb multiplier
- Exact rerolls: the synth reports the seed of every reroll and can replay it
- Engine changes that leave the rest of the track's sound alone
- Silent loading, so a saved patch starts with all its edits in place
- Patterns saved on the synth with its own button, and a factory reset
- A synth player: channel 1 notes play one synth while the pattern is stopped, and every synth setting can be read and set
- Limiters on the jack output and on the USB master (channels 1-2; channels 3-6 stay untouched)

## Differences from JG-RND on v1.3

- Clicking a patch always plays it as generated, or as last saved. Unsaved changes are dropped, and renaming a patch does
  not save them. The master volume is your listening level: it carries over unless a patch was saved with its own.
- Saved engine changes are really sent when a patch is recalled, with the synth's settings (JG-RND could skip them).
- Mutes and solos no longer carry over to the next patch, where a leftover solo could silence it.
- Level knobs rest at 64 (x1) instead of 100, matching v1.4.
- Tempo goes from 50 to 190 BPM, the range v1.4 accepts.
- While the editor is connected, each new patch starts without locks. Close the editor to get v1.4's own behaviour.
- Libraries exported from JG-RND import, but expect them to sound different: v1.4 may generate different patches from
  the same seed, and saved volumes use another scale.
- Some patches start slightly differently each time, because their oscillators run freely. Official v1.4 does this too.
- On the unpatched official v1.4 firmware the editor works with fewer functions.

## What has been tested

`firmware/test/test_patch.py` runs official and patched firmware code side by side in a CPU emulator and compares the
audio sample by sample. The editor was tested in a browser connected to that emulated synth (`firmware/test/fake_rnd.py`).

On one physical RND (December 2026, editor patches 1 and 2, flashed from a Mac):

- Flashing with the editor, and the version and state the synth reports over MIDI afterwards
- By hand and by ear: random patches, the main editor controls, saving and recalling an edited patch, and the type
  filter surviving a power cycle
- Patch 2, also by hand and by ear: saving patterns with the button with and without the editor, moving them into the
  library after a power cycle, the synth player, the hold-to-save switch and the factory reset

Tested in the emulator only: a full RND (99 patterns).

The Mac app was started and checked for storage, MIDI access, export and finding no RND in boot mode. Flashing from the app
has not been tried on a real RND.

Not tested: other RND units, Windows and Linux, and long sessions. The patch's processor load has not been measured;
listening turned up no crackles or dropouts.

## Development

    npm ci
    npm run check && npm run build
    python3 firmware/build.py RNDsynth-v1.4.bin              # rebuild the patch after editing firmware/src/patch.c
    pip install unicorn
    python3 firmware/test/test_patch.py RNDsynth-v1.4.bin    # firmware tests
    python3 firmware/test/fake_rnd.py RNDsynth-v1.4.bin      # editor with an emulated RND

When the patch changes, raise `VER_PATCH` in `firmware/src/patch.c` and `LATEST_FIRMWARE_PATCH` in `src/lib/types.ts`
together. The SysEx commands are listed at the top of `patch.c`. Never commit or share a patched `.bin`: it contains
Cyma Forma's firmware.

## Disclaimer and licence

You use the editor and install the firmware patch entirely at your own risk, with no warranty and no liability. The full
[DISCLAIMER](DISCLAIMER.md) applies. This project is not made, endorsed or supported by Cyma Forma or Bambounou; please do
not ask them for help with it. The editor and patch code are under the MIT [LICENSE](LICENSE), which does not
cover the RND firmware itself.
