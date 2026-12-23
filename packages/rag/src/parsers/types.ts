export type Page = { pageNumber: number; text: string };
export type ParsedDocument = { pages: Page[] };
export type ParseLimits = { maxPages: number; maxCharacters: number; timeoutMs: number };
export type ParseInput = { buffer: Uint8Array; mimeType: string; limits: ParseLimits };
