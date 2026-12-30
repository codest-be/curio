import { UserError } from "./types.ts";

/** Turns what the disk and the database throw into what a person can do about it. */
export function asUserError(e: unknown): UserError {
  if (e instanceof UserError) return e;
  const code = String((e as { code?: unknown })?.code ?? "");
  const text = e instanceof Error ? e.message : String(e);
  if (/^(ENOSPC|EDQUOT|SQLITE_FULL)$/.test(code) || /disk is full|no space left/i.test(text)) return new UserError("The disk is full", "Free some space, then run curio up again. Your pages are as they were.");
  if (/^SQLITE_(NOTADB|CORRUPT)/.test(code) || /file is not a database|database disk image is malformed/.test(text))
    return new UserError("The database .curio/db.sqlite is damaged", "Move it aside with db.sqlite-wal and db.sqlite-shm if they are there. Put the newest file from .curio/backup in its place, under the same name, and run curio up again.");
  if (/^(EACCES|EPERM|EROFS|SQLITE_READONLY|SQLITE_CANTOPEN)/.test(code)) return new UserError(`Curio may not write or read there: ${text}`, "Check who owns the workspace folder, and that the disk is not read-only.");
  if (/^SQLITE_IOERR/.test(code)) return new UserError(`The disk does not answer well: ${text}`, "Check that it is not full and not failing, then run curio up again.");
  return new UserError(`unexpected error: ${text}`);
}
