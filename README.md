# notekip — Minimalist and simple full-tab Notepad Chrome extension with text and markdown support

**notekip** combines the distraction-free simplicity of a minimalist multi-tab notepad with an optional, split-pane Rich Text to Markdown helper designed to help you write, format, and learn Markdown naturally.

Write plain notes with zero visual clutter—or toggle **MD Helper** whenever you want a live side-by-side Rich Text ↔ Markdown workspace.

| Light Mode | Dark Mode |
|---|---|
| ![Light Mode Screenshot](notekip-light.png) | ![Dark Mode Screenshot](notekip-dark.png) |

### Markdown Helper (Split Mode)

![Markdown Helper Screenshot](notekip-markdown.png)

## ✨ Features

### Minimalist Notepad (Default Mode)
- **Tabbed Interface:** Open, switch, double-click to rename, and manage multiple notes simultaneously.
- **Distraction-Free Writing:** Opens straight into a clean full-tab monospace editor with no extra toolbars or chrome.
- **Auto-Save & Cross-Tab Sync:** Notes automatically save locally in Chrome storage, flush on tab hide/close, and stay synchronized across open `notekip` tabs.
- **Light & Dark Mode:** Follows your system theme by default and can be toggled manually anytime.
- **Adjustable Font Size:** Scale text cleanly from `12px` to `24px` across both plain and split views.
- **File Interoperability:**
  - **Open File:** Import `.txt` and `.md` files (up to 2 MB) into a new tab.
  - **Save As...:** Export `.txt` or `.md` files via the native File System API (with download fallback and smart heading-based filenames for generic Markdown tabs).

### Optional Markdown Helper (Split Mode)
- **One-Click Toggle:** Click **MD Helper** in the bottom toolbar (or press `Ctrl+Shift+M` / `Cmd+Shift+M`) to turn any tab into a resizable split-pane Rich Text ↔ Markdown studio.
- **Live Two-Way Sync:**
  - Format visually on the **left** (Rich Text) and watch clean raw Markdown appear in real time on the **right**.
  - Edit the raw Markdown directly on the **right** and see the Rich Text pane respond live—ideal for learning and experimenting with Markdown syntax.
- **Contextual Formatting Bar & Learning Tooltips:** Formatting controls (**Bold**, *Italic*, `Inline Code`, Code Block, H1–H3, Bullet/Numbered Lists, Blockquote, and Link) live inside the Rich Text pane and reveal their exact Markdown syntax and shortcuts on hover.
- **One-Click Copy:** Copy generated Markdown from the Markdown pane header with a single click.
- **Resizable Split View:** Drag the vertical divider to adjust pane widths, or double-click it to reset to 50/50.
- **Per-Tab Mode:** Keep plain scratchpads uncluttered alongside Markdown-assisted tabs (marked with a subtle `MD` badge).
- **Privacy-First & Zero Dependencies:** Runs 100% locally under a strict Content Security Policy with no external scripts, requests, or trackers.

## 🚀 Installation

### From Chrome Web Store
1. Open Google Chrome and navigate to the [notekip Chrome Web Store listing](https://chromewebstore.google.com/detail/fofdgmnmjnnlgkhnocpgcmdogcfaihcm).
2. Click the **"Add to Chrome"** button.
3. Click the **Extensions** puzzle icon in Chrome's toolbar and pin **notekip** for quick access.

### From Source (Unpacked)
1. Clone or download this repository.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `notekip` folder.
5. Click the **Extensions** puzzle icon in Chrome's toolbar and pin **notekip** for quick access.

## 🛠️ Usage & Shortcuts

- **Opening the App:** Click the `notekip` extension icon in your browser toolbar to open a new notepad tab.
- **New Tab:** Click **+** in the tab bar.
- **Rename Tab:** Double-click a tab title (`Enter` to save, `Esc` to cancel).
- **Closing Notes:** Click the `×` on a tab to delete it (requires confirmation).
- **Toggle MD Helper:** Click **MD Helper** or press `Ctrl+Shift+M` (`Cmd+Shift+M` on macOS).
- **Feedback:** Click the feedback icon in the bottom-right toolbar to open a GitHub issue.
- **Rich Text Formatting Shortcuts (in Split Mode):**
  - `Ctrl+B` / `Cmd+B` — Bold (`**text**`)
  - `Ctrl+I` / `Cmd+I` — Italic (`*text*`)
  - `Ctrl+E` / `Cmd+E` — Inline Code (`` `code` ``)
  - `Ctrl+K` / `Cmd+K` — Insert / Edit Link (`[text](url)`)
  - `Ctrl+Click` / `Cmd+Click` (on an external link) — Open link in a new tab
  - `Tab` (inside Code Block) — Indent by 2 spaces
  - `Shift+Enter` (inside Code Block) — Exit code block into a new paragraph

## 📂 Project Structure

- `manifest.json`: Chrome Extension Manifest V3 configuration, minimal permissions, and strict CSP.
- `background.js`: Service worker that opens `notekip` in a new tab when clicking the extension icon.
- `notekip.html`: Main multi-tab notepad and collapsible split-pane Markdown workspace markup.
- `notepad.html`: Lightweight redirect stub to `notekip.html` for seamless v1 → v2 upgrades.
- `styles.css`: Unified light/dark themes, minimalist plain mode, split-pane layout, and hover syntax tooltips.
- `markdown.js`: Zero-dependency bidirectional DOM ↔ Markdown engine and HTML/URL sanitizer.
- `script.js`: Tab management, bidirectional sync, formatting commands, split resizing, File I/O, and storage persistence.
- `icon.png`: Extension icon (128×128).

## 🔒 Permissions

`notekip` requests only the minimum permission required:
- `storage`: Used exclusively to save your notes, active tab, theme, font size, and split ratio locally on your device.

## 📄 License

This project is open-source and available under the [Apache License 2.0](LICENSE).
