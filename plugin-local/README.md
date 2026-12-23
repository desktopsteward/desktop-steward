# Desktop Steward (local)

Safe hands for Claude on your own computer. Claude can find, read, tidy and organize your files, but only inside the folders you allow, with a confirmation window before anything risky and undo for every change. It runs entirely on your computer: no account, no server, no sign-in, and it sends nothing anywhere.

It works in Claude Code and in Cowork sessions on your computer. It needs Node.js 20 or later (Claude Code users usually have it; otherwise get it from nodejs.org).

## Tools

- Look: `list_folder`, `read_file` (text files and images), `file_info`, `search_files` (by name or by text inside), `find_duplicates`, `disk_usage`, `show_rules`, `history`.
- Change: `write_file`, `edit_file`, `create_folder`, `move_files`, `delete_files`, `undo`.

## What it can do in your name

- **Delete:** `delete_files` deletes files and folders you name. It always opens a confirmation window on your computer first, and deleted items are kept for a week and can be brought back with `undo`. `write_file` can replace an existing file (it asks first; the old version is kept for `undo`).
- **Change files:** `write_file`, `edit_file`, `create_folder` and `move_files` create or change files only in the folders you opened for changes. Moves never overwrite, and moving more than 10 items asks first. Every change is recorded and can be undone with `undo`.
- It does not send, publish, pay, or change who has access to anything. It has no network code at all.

## Which folders

By default Claude may read Desktop, Documents, Downloads and Pictures, and change only `Documents/AI Workspace` and Downloads. Password stores, keys, browser data, mail and system folders are always off limits. To change the folders, edit `~/.desktop-steward/config.json`:

```json
{ "mode": "simple", "readFolders": ["~/Documents", "~/Desktop"], "writeFolders": ["~/Documents/AI Workspace"], "askBeforeDelete": true }
```

## More tools

For PDFs (fill in, sign, combine), Word and Excel text, bank statements, scans, email and calendar, and Claude on the web or phone, use the free Desktop Steward app from https://desktopsteward.com/download/ and the plugin "Desktop Steward".

## Links

- Website and guides: https://desktopsteward.com/claude/
- Privacy policy: https://desktopsteward.com/privacy/
- Terms: https://desktopsteward.com/terms/
- Source: https://github.com/desktopsteward/desktop-steward (`src/`)
- Support: https://github.com/desktopsteward/desktop-steward/issues
