/** Mirrors the backend: appended by the server to every WhatsApp message a business sends. */
export const WHATSAPP_FOOTER_URL = "https://www.blisssolution.in";
export const WHATSAPP_FOOTER = `— Powered by *TBS* · ${WHATSAPP_FOOTER_URL}`;

export function withFooter(text: string) {
  const body = String(text || "").trim();
  if (body.endsWith(WHATSAPP_FOOTER)) return body;
  return body ? `${body}\n\n${WHATSAPP_FOOTER}` : WHATSAPP_FOOTER;
}
