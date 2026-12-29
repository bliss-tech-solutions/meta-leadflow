/** Mirrors the backend: appended by the server to every WhatsApp message a business sends. */
export const WHATSAPP_FOOTER_URL = "https://www.blisssolution.in";
export const WHATSAPP_FOOTER = `— Powered by TBS · ${WHATSAPP_FOOTER_URL}`;
/** The earlier footer (bold TBS), replaced rather than doubled. */
const LEGACY_FOOTER = `— Powered by *TBS* · ${WHATSAPP_FOOTER_URL}`;

export function withFooter(text: string) {
  let body = String(text || "").trim();
  if (body.endsWith(LEGACY_FOOTER)) body = body.slice(0, -LEGACY_FOOTER.length).trim();
  if (body.endsWith(WHATSAPP_FOOTER)) return body;
  return body ? `${body}\n\n${WHATSAPP_FOOTER}` : WHATSAPP_FOOTER;
}
