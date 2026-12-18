/**
 * Detects a plain "roll back the last change" request in demo mode.
 *
 * Kept free of server-only imports so the chat can recognize the request
 * and roll back the visitor's latest applied changeset itself. Requests that
 * name an amount or a count ("revert to $129.99", "undo the last 2") are not
 * treated as a plain rollback.
 */

const ROLLBACK_WORDS = /\b(roll\s?back|undo|revert|reverse)\b/i;

export function isRollbackRequest(userText: string): boolean {
  return ROLLBACK_WORDS.test(userText) && !/[$%\d]/.test(userText);
}

/** Shown when a rollback request reaches the server instead of the chat. */
export const ROLLBACK_GUIDANCE =
  "To undo a change, open the Timeline and use Roll back on the most recent applied change, " +
  "or type \"Roll back the last changeset\" in Chat. Changes roll back newest first.";
