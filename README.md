# Desktop Steward

[![desktopsteward/desktop-steward MCP server](https://glama.ai/mcp/servers/desktopsteward/desktop-steward/badges/score.svg)](https://glama.ai/mcp/servers/desktopsteward/desktop-steward)

Safe hands for Claude and ChatGPT on your computer. Desktop Steward lets the AI you already use tidy, find and change your files, fill in PDFs, read bank statements and sort your inbox, with plain folder rules, a confirmation window on the computer before anything risky, and undo for every change. Free on Mac and Windows.

Website and download: https://desktopsteward.com

## What it does

- **Rules in plain words.** You choose which folders Claude may read and which it may change. Everything else is invisible to it.
- **Asks before anything risky.** Deleting, replacing a file, or moving many files opens a confirmation window on your computer. The model cannot answer it.
- **Undo for 7 days.** Old versions are kept before a change; deleted files wait in a holding area; `undo` brings them back.
- **Off limits, always.** Passwords, keys, browser data, mail, system folders, and anything that runs on double-click. No terminal, no network, no telemetry.
- **Ready-made tasks** in the chat's + menu: tidy Downloads, find duplicate photos, free disk space, tidy the Desktop, find documents by topic, rename photos by date.

Read [SECURITY.md](SECURITY.md) for the threat model, including what it does not protect against.

## What it can do in your name

Most tools only read. These change things or reach outside the computer, always within the folders and features you turned on:

- **Delete:** `delete_files` (always asks first; kept a week for `undo`); `write_file` can replace a file (asks first); `mark_email action=junk` moves chosen email to junk (asks first, never deletes email).
- **Send:** `unsubscribe` sends the newsletter senders you choose their one-click unsubscribe request, or opens their unsubscribe page (asks first). `draft_email` only opens a draft: you press Send. `check_email` and `check_scam` look up the age of domains named in a message (only the domain name is sent).
- **Change mail and calendar:** `mark_email` moves or flags chosen email and, only with `auto_rule`, adds a mail rule; `calendar` adds events and reminders (asks first, never invites anyone).
- **Change access:** `remote_access` turns remote access on or off, makes a one-time sign-in code, or signs every app out.

It cannot pay, buy, publish or post anything. Every file change can be undone.

## Install

- **Claude Desktop:** download the `.mcpb` for your platform from the website and open it; Claude Desktop installs it like a browser extension. Press Save; the defaults are sensible.
- **ChatGPT:** install the Desktop Steward app for Mac or Windows from the website, then add [Desktop Steward from the ChatGPT plugin directory](https://chatgpt.com/plugins/plugin_asdk_app_6aec32e970ac8191bab9ef71770bdf3a) and sign in with the code shown in the app's panel.

In Claude Code or Cowork: install the app from the website, then add the [Desktop Steward plugin](https://claude.ai/customize/plugins/id/0c4d7f5b-c877-4542-b675-1ccff02eef34%40anthropic-plugin-directory?via=directory) from the Claude plugin directory (its source is the `plugin/` folder of this repository) and sign in with the 8-digit code shown in the app's panel. The plugin reaches the app on your computer through relay.desktopsteward.com, so the computer has to be on.

## Tools

`list_folder`, `read_file` (text and images; PDF and DOCX in the full app), `write_file`, `edit_file`, `create_folder`, `move_files`, `delete_files`, `search_files`, `file_info`, `disk_usage`, `find_duplicates`, `undo`, `history`, `show_rules`.

## Public core and the official bundle

This repository is the core of Desktop Steward: the file tools, the folder rules, the confirmation step and undo. Everything that touches your files is here and can be audited. The official app from desktopsteward.com is built from this core plus extras that are not in this repository. The extras use the same rules, confirmations and undo as the core:

- **Paperwork and PDFs:** fill in PDF forms (`fill_pdf`), sign them (`sign_pdf`), remove personal details for good (`redact_pdf`), split, merge and rotate pages (`pdf_pages`), make PDFs from images, scans or documents (`make_pdf`, `images_to_pdf`, `scans_to_pdf`), convert Word, Excel and PowerPoint files (`convert_document`), shrink files to send them (`make_smaller`).
- **Documents, presentations and charts:** write formatted Word documents with headings, tables, pictures from the computer and charts (`make_document`), make PowerPoint presentations with charts, tables, photos and speaker notes (`make_presentation`), add Excel charts to spreadsheets (`make_spreadsheet`). The files are made on the computer and stay editable in Word, PowerPoint, Excel, Pages, Keynote, Numbers, LibreOffice and Google.
- **Money and deadlines:** read bank statements (`analyze_statement`), turn receipts into a spreadsheet (`receipts_to_table`, `make_spreadsheet`), find bills and subscriptions in your email (`find_subscriptions`), find deadlines in letters and contracts (`find_deadlines`).
- **Inbox** (Apple Mail or classic Outlook; off until you turn it on in the panel): a summary of what came in and what needs a reply, sorting into spam, invitations, bills, newsletters and personal mail in 15 languages (`inbox`), moving mail to Junk or into folders, several folders at once, optionally with a mail-app rule for new mail (`mark_email`), meeting invitations into the calendar, newsletters ranked by volume and one-click unsubscribe (`unsubscribe`). Headers are used to classify; nothing is deleted; every move asks first.
- **Email, calendar and scams** (email and calendar are off until you turn them on in the panel): check an email for phishing (`check_email`), save email attachments (`save_attachments`), draft replies (`draft_email`), add events and reminders (`calendar`), check a message or link for scams (`check_scam`).
- **Photos and scans:** read the text in photos, screenshots and scans on the computer (`read_scans`), list a folder with a short look inside each file (`describe_files`), convert iPhone photos and make them ready to send (`prepare_images`).
- **Around the files:** a local panel with Undo buttons, rename files by what they are and sort them into folders (`tidy_folder`), pack and unpack zip archives (`zip_files`, `unzip_file`), open a file in its app (`open_file`), connection to ChatGPT, Claude on the web and the phone through relay.desktopsteward.com (300 tool calls a month free, unlimited with Pro).

## What is in this repository

- `plugin/` is the Claude plugin for Claude Code and Cowork. It connects to the Desktop Steward app on your computer through `relay.desktopsteward.com/mcp` (sign-in with the 8-digit code from the app), so it has every tool of the app, PDFs, statements and email included. Install the app from desktopsteward.com first.
- `plugin-local/` is the local plugin: the core below runs on your computer as `node server/index.mjs`, with the file tools only, no account and no network.
- `src/` is the readable source of the core: the file tools, the folder rules, the confirmation step and undo. `dist/` is a self-contained build of it: `node dist/index.mjs` runs the core alone as a local MCP server with the file tools only (no PDF/Word text reader, search in plain Node).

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
