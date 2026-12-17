/**
 * Shared Google Sheets v4 REST helpers.
 *
 * Used by Reader Agent, Writer Agent, and Voice session persistence.
 */

function getSheetId(): string {
  const sheetId = process.env.GOOGLE_SHEET_ID;
  if (!sheetId) {
    throw new Error("GOOGLE_SHEET_ID env var is not set");
  }
  return sheetId;
}

function sheetValuesUrl(range: string, suffix = ""): string {
  return `https://sheets.googleapis.com/v4/spreadsheets/${getSheetId()}/values/${encodeURIComponent(range)}${suffix}`;
}

export async function fetchSheetRows(
  range: string,
  accessToken: string,
): Promise<string[][]> {
  const res = await fetch(sheetValuesUrl(range), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Google Sheets API GET ${res.status}: ${body}`);
  }
  const data: { values?: string[][] } = await res.json();
  return data.values ?? [];
}

export async function updateSheetCell(
  range: string,
  value: string,
  accessToken: string,
): Promise<void> {
  const res = await fetch(sheetValuesUrl(range, "?valueInputOption=USER_ENTERED"), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ range, values: [[value]] }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Google Sheets API PUT ${res.status}: ${body}`);
  }
}

export async function appendSheetRow(
  range: string,
  row: (string | number | boolean)[],
  accessToken: string,
): Promise<void> {
  const res = await fetch(
    sheetValuesUrl(range, ":append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS"),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ range, values: [row] }),
    },
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Google Sheets API APPEND ${res.status}: ${body}`);
  }
}
