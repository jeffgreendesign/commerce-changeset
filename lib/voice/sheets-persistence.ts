/**
 * Google Sheets persistence for voice session logs.
 *
 * Uses the same Token Vault OBO pattern as the writer agent.
 * Stores session data in a "Voice Sessions" tab within the existing
 * GOOGLE_SHEET_ID spreadsheet.
 *
 * Sheet columns:
 *   A=userId, B=sessionId, C=timestamp, D=dayOfWeek, E=hourOfDay,
 *   F=avgStressLevel, G=avgSpeechPace, H=operationTypes (JSON),
 *   I=operationCount, J=errorCount, K=sessionDurationMinutes,
 *   L=emotionalStateTransitions (JSON), M=toolCallSummary (JSON),
 *   N=peakStressLevel, O=model
 */

import type { ExtendedVoiceSessionLog, SpeechPace } from "./types";
import { appendSheetRow, fetchSheetRows } from "@/lib/sheets";

const SHEET_RANGE = "Voice Sessions!A:O";

/**
 * Append a voice session log to the Google Sheets "Voice Sessions" tab.
 */
export async function appendSessionToSheet(
  log: ExtendedVoiceSessionLog,
  accessToken: string
): Promise<void> {
  await appendSheetRow(
    SHEET_RANGE,
    [
      log.userId,
      log.sessionId,
      log.timestamp,
      log.dayOfWeek,
      log.hourOfDay,
      log.avgStressLevel,
      log.avgSpeechPace,
      JSON.stringify(log.operationTypes),
      log.operationCount,
      log.errorCount,
      log.sessionDurationMinutes,
      JSON.stringify(log.emotionalStateTransitions),
      JSON.stringify(log.toolCallSummary),
      log.peakStressLevel,
      log.model,
    ],
    accessToken,
  );
}

/**
 * Read all voice session logs for a specific user from Google Sheets.
 */
export async function readUserSessionsFromSheet(
  userId: string,
  accessToken: string
): Promise<ExtendedVoiceSessionLog[]> {
  const all = await readAllSessionsFromSheet(accessToken);
  return all.filter((log) => log.userId === userId);
}

/**
 * Read all voice session logs from Google Sheets (all users).
 */
async function readAllSessionsFromSheet(
  accessToken: string
): Promise<ExtendedVoiceSessionLog[]> {
  const rows = await fetchSheetRows(SHEET_RANGE, accessToken);

  // Skip header row (if present)
  const dataRows = rows.length > 0 && rows[0][0] === "userId" ? rows.slice(1) : rows;

  return dataRows
    .filter((row) => row.length >= 11) // minimum required columns
    .map((row) => ({
      userId: row[0] ?? "",
      sessionId: row[1] ?? "",
      timestamp: row[2] ?? "",
      dayOfWeek: row[3] ?? "",
      hourOfDay: parseInt(row[4] ?? "0", 10),
      avgStressLevel: parseFloat(row[5] ?? "0"),
      avgSpeechPace: (row[6] ?? "normal") as SpeechPace,
      operationTypes: safeParseJSON<string[]>(row[7], []),
      operationCount: parseInt(row[8] ?? "0", 10),
      errorCount: parseInt(row[9] ?? "0", 10),
      sessionDurationMinutes: parseFloat(row[10] ?? "0"),
      emotionalStateTransitions: safeParseJSON(row[11], []),
      toolCallSummary: safeParseJSON(row[12], []),
      peakStressLevel: parseFloat(row[13] ?? "0"),
      model: row[14] ?? "unknown",
    }));
}

function safeParseJSON<T>(value: string | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
