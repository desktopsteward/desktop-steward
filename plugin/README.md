# Desktop Steward

Let Claude work with the files and paperwork on your own computer, safely: tidy and find files, combine, fill in and sign PDFs, read bank statements and bills, find deadlines, write Word documents and presentations, check messages for scams, and look over your inbox and calendar. Claude asks before anything risky, and every file change can be undone.

The plugin connects Claude to the free Desktop Steward app on your Mac or Windows PC through the Desktop Steward relay (`https://relay.desktopsteward.com/mcp`). Get the app at https://desktopsteward.com/download/, then sign in with the 8-digit code shown in its panel. Claude can only reach the folders you open in the app.

## What it can do in your name

Most tools only read. These tools change things on your computer or reach outside it:

**Delete**
- `delete_files` deletes files and folders you name. It always opens a confirmation window on your computer first. Deleted items are kept for a week and can be brought back with `undo`.
- `write_file` can replace an existing file (asks first; the old version is kept for `undo`).
- `mark_email` with `action=junk` moves chosen emails to the junk folder (after a confirmation). It never deletes email.

**Send**
- `unsubscribe` unsubscribes you from newsletter senders you choose: after one confirmation it sends the sender's one-click unsubscribe request, or opens the sender's unsubscribe page in your browser for you to finish. This tells those senders you want no more mail.
- `draft_email` opens a new email or reply in your mail app with the text filled in. It never sends: you review and press Send yourself.
- `check_email` and `check_scam` look up the age of web domains named in a message (a public domain-registration lookup). Only the domain name is sent, never the message.

**Change your mail and calendar**
- `mark_email` moves chosen emails to folders, flags them, and (only when you ask for `auto_rule`) adds a mail rule that sorts future mail from those senders into the same folder.
- `calendar` adds events and reminders after a confirmation. It adds no attendees, so it never sends invitations.

**Change files**
- `move_files`, `create_folder`, `edit_file`, `write_file`, `zip_files`, `unzip_file` and the document tools (`make_pdf`, `fill_pdf`, `sign_pdf`, `pdf_pages`, `redact_pdf`, `make_document`, `make_presentation`, `make_spreadsheet`, `convert_document`, `make_smaller`, `prepare_images`, `save_attachments`) create or change files only in the folders you opened for changes. Each change is recorded and can be undone with `undo`; document tools save a new file and leave the original as it is.

**Change access**
- `remote_access` (in the Desktop Steward app and its Claude Desktop extension, not offered through this plugin) turns remote access on or off: it makes a one-time sign-in code for another chat app, or signs every app out. Which folders the AI may read or change is set only by you, in the app's panel.

It cannot pay, buy, publish or post anything, and it cannot change who can see your files or sign in to your accounts. Email and calendar tools are off until you turn them on in the app's panel.

## Safety

- Only the folders you choose are readable, and only the ones you choose can be changed. Password stores, keys, browser data and system folders are always off limits.
- Deleting, replacing a file and moving many files always open a confirmation window on your computer, and wait for your answer.
- Every file change is in the history (`history`) and can be undone (`undo`).

## Links

- Website and guides: https://desktopsteward.com/claude/
- Privacy policy: https://desktopsteward.com/privacy/
- Terms: https://desktopsteward.com/terms/
- Support: https://github.com/desktopsteward/desktop-steward/issues
