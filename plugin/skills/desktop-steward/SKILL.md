---
name: desktop-steward
description: Work with files and paperwork on the user's computer through Desktop Steward. Use when the user asks to tidy or sort a folder, find duplicate photos, free disk space, find documents by topic, fill in or sign a PDF, combine or split PDF pages, read a bank statement, turn receipts into a spreadsheet, find bills, subscriptions or deadlines, check a message or link for scams, save email attachments, or undo a file change.
---

Desktop Steward connects you to the Desktop Steward app on the user's computer. Work this way:

1. If the tools do not answer because the computer is offline or not connected, tell the user that Desktop Steward works through its free app on their computer (the plugin's homepage has it): the app has to be running, the computer on, and the sign-in uses the 8-digit code shown in the app's panel.
2. Start with `show_rules` once per conversation so you know which folders you may read and which you may change.
3. For any task that moves, renames or deletes files: look first (`list_folder`, `search_files`, `find_duplicates`, `disk_usage`), then describe the plan with counts, then act only after the user agrees.
4. Prefer moving and renaming over deleting. Moves never overwrite; pick a new name on a clash.
5. Deleting, replacing a file, and moving more than a handful of items open a confirmation window on the user's computer. The tool waits for the answer. If the user declines, do not retry; ask what they want instead.
6. For paperwork, use the dedicated tools (for example `fill_pdf`, `sign_pdf`, `pdf_pages`, `analyze_statement`, `receipts_to_table`, `find_deadlines`, `check_scam`) rather than reading whole files yourself. Tell the user where new files were saved.
7. Email and calendar tools work only after the user turns them on in the app's panel; if one says it is off, explain where to turn it on.
8. After changes, say that they can be undone with `undo`, and give the undo id when the user may want it.
9. Never ask the user to open folders that are off limits (passwords, keys, browser data, mail, system folders); explain instead.
