# Helix Trainer (VS Code & Zed Edition)

An interactive browser-based trainer for the **Helix (`hx`)** post-modern modal editor, tailored for developers coming from **VS Code** and **Zed**.

## Quick Start

Open `index.html` directly in any browser (zero build step or server required):

```bash
open index.html
```

Or serve locally over HTTP:

```bash
python3 -m http.server 8765
```

## What's Inside

- **8 Progressive Modules (33 Hands-On Challenges)** + **One-Click Topic Filters** (`Copy / Paste`, `Duplicate`, `Search`, `Multi-Carets & Multiline`, `Select All Occurrences`):
  1. **Modal Basics & Home Row**: Block cursor semantics, `hjkl`, `d`, `i`/`a`/`I`/`A`, `o`/`O`, `u`/`U`, `:w`.
  2. **Selection → Action**: Word motions (`w`, `e`, `b`, `W`, `E`, `B`), `c`, `x`, `J`, `>`/`<`, Select mode (`v`), `;`, `Alt-;`.
  3. **Copy, Paste & Duplicate**: `y`, `p` (after), `P` (before), `Space y`/`Space p` (system clipboard), `R` (overwrite without clobbering yank), parallel multi-caret copy/paste, `xyp`/`2xyp` line & block duplicate, and `xy3p` multi-copy duplicate.
  4. **Goto, Snipe & Search**: Goto popup (`gg`, `ge`, `gh`, `gl`, `gs`), `f`/`t`/`F`/`T` + `r`, incremental regex search (`/`, `?`, `n`, `N`) with live match highlighting, and word-bounded `*` + `v` + `n` (Helix's `Cmd+D`).
  5. **Multi-Carets & Multiline Selection**: Column carets (`C`, `Alt-C`, `,`, plus `Option+Click`), multiline block → per-line carets (`x` + `Alt-s` + `I`/`A`), inline delimiter split (`S`), column align (`&`), and caret cycling/pruning (`(`, `)`, `Alt-,`, `Ctrl-a`).
  6. **Select All Occurrences**: Whole-file `%` + `s` (`Cmd+Shift+L`), zero-retype current-word `miw` → `*` → `%` → `s` → `Ctrl-r /` → `Enter`, and block-scoped `mi{` + `s`.
  7. **Match Mode & Structure**: `mm`, `miw`/`mip`, `mi(`, `ms"`, `md(`, `mr'"`, `Ctrl-c`, and `Space r` symbol rename.
  8. **Refactor Golf (Boss Levels)**: Real-world multi-step code surgery with Par scoring.
- **Live `"Yank` & `/Search` Register HUD**: Inspect single and multi-caret clipboard arrays and active search regexes in real time.
- **▶ Watch Optimal Demo**: Step-by-step animated replay of the Par Helix combo on every challenge.
- **Free Sandbox Playground** & **VS Code / Zed → Helix Rosetta Stone**.

## Running Engine & Curriculum Verification

```bash
node test.js
```
