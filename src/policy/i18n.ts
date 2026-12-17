import { execFileSync } from "node:child_process";

/** Language of the person at the computer (not of the chat), for the confirmation dialogs. */
export type Lang = "en" | "ru" | "de" | "fr" | "es" | "ja";

let cached: Lang | undefined;
export function systemLang(): Lang {
  if (cached) return cached;
  let tag = "";
  try {
    if (process.platform === "darwin") tag = execFileSync("defaults", ["read", "-g", "AppleLocale"], { timeout: 3000 }).toString().trim();
    else if (process.platform === "win32") tag = execFileSync("powershell.exe", ["-NoProfile", "-Command", "(Get-Culture).Name"], { timeout: 5000 }).toString().trim();
  } catch { /* fall back to env */ }
  if (!tag) tag = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "en";
  const code = tag.slice(0, 2).toLowerCase();
  cached = (["en", "ru", "de", "fr", "es", "ja"] as Lang[]).includes(code as Lang) ? (code as Lang) : "en";
  return cached;
}

type Strings = {
  allow: string; deny: string; title: string;
  del: (n: number, sample: string, days: number) => string;
  replace: (name: string) => string;
  move: (n: number, from: string, to: string) => string;
  /** Third button: allow this kind of action from now on. */
  always: string;
  /** What each kind covers, for the window and the panel. */
  kinds: Record<"files" | "delete" | "mail" | "calendar" | "unsubscribe", string>;
  /** Line under the question explaining the third button. */
  alwaysNote: (kind: string) => string;
};

const T: Record<Lang, Strings> = {
  en: { allow: "Allow", deny: "Don't allow", title: "Desktop Steward",
    del: (n, s, d) => `Delete ${n} item${n === 1 ? "" : "s"}? ${s}. Kept for ${d} days and can be undone.`,
    replace: (f) => `Replace the existing file ${f}? The old version is kept for undo.`,
    move: (n, a, b) => `Move or rename ${n} items? For example ${a} → ${b}. This can be undone.`,
    always: "Always allow", kinds: {"files": "replacing, moving and renaming files", "delete": "deleting files (kept for undo)", "mail": "moving, flagging and marking emails", "calendar": "adding calendar events and reminders", "unsubscribe": "unsubscribing from newsletters"},
    alwaysNote: (k) => `“Always allow” stops asking about ${k}; it can be switched back in the Desktop Steward panel.` },
  ru: { allow: "Разрешить", deny: "Не разрешать", title: "Desktop Steward",
    del: (n, s, d) => `Удалить ${n} ${n === 1 ? "объект" : n < 5 ? "объекта" : "объектов"}? ${s}. Хранится ${d} дней, можно отменить.`,
    replace: (f) => `Заменить существующий файл ${f}? Старая версия сохранится для отмены.`,
    move: (n, a, b) => `Переместить или переименовать ${n} объектов? Например ${a} → ${b}. Это можно отменить.`,
    always: "Разрешать всегда", kinds: {"files": "замена, перемещение и переименование файлов", "delete": "удаление файлов (с возможностью отмены)", "mail": "перемещение и пометка писем", "calendar": "добавление событий и напоминаний", "unsubscribe": "отписка от рассылок"},
    alwaysNote: (k) => `«Разрешать всегда» — больше не спрашивать про: ${k}. Вернуть можно в панели Desktop Steward.` },
  de: { allow: "Erlauben", deny: "Nicht erlauben", title: "Desktop Steward",
    del: (n, s, d) => `${n} Element${n === 1 ? "" : "e"} löschen? ${s}. Wird ${d} Tage aufbewahrt und kann rückgängig gemacht werden.`,
    replace: (f) => `Vorhandene Datei ${f} ersetzen? Die alte Version bleibt zum Rückgängigmachen erhalten.`,
    move: (n, a, b) => `${n} Elemente verschieben oder umbenennen? Zum Beispiel ${a} → ${b}. Kann rückgängig gemacht werden.`,
    always: "Immer erlauben", kinds: {"files": "Dateien ersetzen, verschieben und umbenennen", "delete": "Dateien löschen (rückgängig machbar)", "mail": "E-Mails verschieben und markieren", "calendar": "Termine und Erinnerungen anlegen", "unsubscribe": "Newsletter abbestellen"},
    alwaysNote: (k) => `„Immer erlauben“ fragt nicht mehr bei: ${k}. Zurückstellen im Desktop-Steward-Panel.` },
  fr: { allow: "Autoriser", deny: "Ne pas autoriser", title: "Desktop Steward",
    del: (n, s, d) => `Supprimer ${n} élément${n === 1 ? "" : "s"} ? ${s}. Conservé ${d} jours, annulable.`,
    replace: (f) => `Remplacer le fichier existant ${f} ? L'ancienne version est conservée pour annulation.`,
    move: (n, a, b) => `Déplacer ou renommer ${n} éléments ? Par exemple ${a} → ${b}. Annulable.`,
    always: "Toujours autoriser", kinds: {"files": "remplacer, déplacer et renommer des fichiers", "delete": "supprimer des fichiers (annulable)", "mail": "déplacer et marquer des e-mails", "calendar": "ajouter des événements et rappels", "unsubscribe": "se désabonner des newsletters"},
    alwaysNote: (k) => `« Toujours autoriser » ne demande plus pour : ${k}. Modifiable dans le panneau Desktop Steward.` },
  es: { allow: "Permitir", deny: "No permitir", title: "Desktop Steward",
    del: (n, s, d) => `¿Eliminar ${n} elemento${n === 1 ? "" : "s"}? ${s}. Se guarda ${d} días y se puede deshacer.`,
    replace: (f) => `¿Reemplazar el archivo existente ${f}? La versión anterior se guarda para deshacer.`,
    move: (n, a, b) => `¿Mover o renombrar ${n} elementos? Por ejemplo ${a} → ${b}. Se puede deshacer.`,
    always: "Permitir siempre", kinds: {"files": "reemplazar, mover y renombrar archivos", "delete": "eliminar archivos (se puede deshacer)", "mail": "mover y marcar correos", "calendar": "añadir eventos y recordatorios", "unsubscribe": "darse de baja de boletines"},
    alwaysNote: (k) => `«Permitir siempre» deja de preguntar por: ${k}. Se cambia en el panel de Desktop Steward.` },
  ja: { allow: "許可", deny: "許可しない", title: "Desktop Steward",
    del: (n, s, d) => `${n}件を削除しますか？ ${s}。${d}日間保管され、元に戻せます。`,
    replace: (f) => `既存のファイル ${f} を置き換えますか？ 元のバージョンは保管されます。`,
    move: (n, a, b) => `${n}件を移動または名前変更しますか？ 例: ${a} → ${b}。元に戻せます。`,
    always: "常に許可", kinds: {"files": "ファイルの置き換え・移動・名前変更", "delete": "ファイルの削除（元に戻せます）", "mail": "メールの移動とマーク", "calendar": "予定とリマインダーの追加", "unsubscribe": "ニュースレターの配信停止"},
    alwaysNote: (k) => `「常に許可」を選ぶと、次の操作は確認しません: ${k}。Desktop Steward のパネルで戻せます。` },
};

export function t(): Strings {
  return T[systemLang()];
}
