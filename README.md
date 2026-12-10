# Desktop Steward

[![desktopsteward/desktop-steward MCP server](https://glama.ai/mcp/servers/desktopsteward/desktop-steward/badges/score.svg)](https://glama.ai/mcp/servers/desktopsteward/desktop-steward)

Safe hands for Claude on your computer. A free extension for Claude Desktop that lets Claude tidy, find and organize your files with plain folder rules, a confirmation window before anything risky, and undo for every change.

Website and download: https://desktopsteward.com

## What it does

- **Rules in plain words.** You choose which folders Claude may read and which it may change. Everything else is invisible to it.
- **Asks before anything risky.** Deleting, replacing a file, or moving many files opens a confirmation window on your computer. The model cannot answer it.
- **Undo for 7 days.** Old versions are kept before a change; deleted files wait in a holding area; `undo` brings them back.
- **Off limits, always.** Passwords, keys, browser data, mail, system folders, and anything that runs on double-click. No terminal, no network, no telemetry.
- **Ready-made tasks** in the chat's + menu: tidy Downloads, find duplicate photos, free disk space, tidy the Desktop, find documents by topic, rename photos by date.

Read [SECURITY.md](SECURITY.md) for the threat model, including what it does not protect against.

## Install

Download the `.mcpb` for your platform from the website or the Releases page and double-click it. Claude Desktop installs it like a browser extension. Press Save; the defaults are sensible.

## Tools

`list_folder`, `read_file` (text and images; PDF and DOCX in the full app), `write_file`, `edit_file`, `create_folder`, `move_files`, `delete_files`, `search_files`, `file_info`, `disk_usage`, `find_duplicates`, `undo`, `history`, `show_rules`.

## Public core and the official bundle

This repository is the core of Desktop Steward: the file tools, the folder rules, the confirmation step and undo. Everything that touches your files is here and can be audited. The official bundle from desktopsteward.com is built from this core plus extras that are not in this repository: a local panel with Undo buttons, images-to-PDF, zip/unzip, opening files, remote access from the phone (Pro). The extras use the same rules, confirmations and undo as the core.

## What is in this repository

`dist/` is the plugin as Claude Code and Cowork run it: one self-contained bundle (no install step, nothing downloaded), built from `src/` with esbuild. `src/` is the readable source of the same code. This plugin build has no PDF/Word text reader and no ripgrep binary: search uses plain Node, and the full app from desktopsteward.com reads PDF and Word files.

## Configuration

Settings live in the Claude Desktop extension panel, or in `~/.desktop-steward/config.json`:

| Key | Default | Meaning |
|---|---|---|
| `readFolders` | Desktop, Documents, Downloads, Pictures | Folders Claude may read and search |
| `writeFolders` | Documents/AI Workspace, Downloads | Folders Claude may change |
| `askBeforeDelete` | true | Confirmation window before deleting |
| `confirmThreshold` | 10 | Moving more items than this asks first |
| `keepHistoryDays` | 7 | How long undo copies and deleted files are kept |

## Privacy

Desktop Steward reads only the folders you opened to it and keeps copies of changed or deleted files for undo in `~/.desktop-steward` on your own computer (7 days by default). The core sends nothing anywhere and has no telemetry. Full policy: [Privacy](https://desktopsteward.com/privacy/) · Security model: [Security](https://desktopsteward.com/security/) · Contact: hello@desktopsteward.com

## License

MIT. Copyright ED&EU LTD. Desktop Steward is not affiliated with Anthropic.
