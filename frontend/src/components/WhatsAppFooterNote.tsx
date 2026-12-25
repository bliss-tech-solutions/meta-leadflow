import { Lock } from "lucide-react";
import { WHATSAPP_FOOTER_URL } from "../lib/whatsappFooter";

/** Read-only notice of the fixed TBS footer shown under message editors. */
export default function WhatsAppFooterNote({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-start gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-[11px] text-slate-500 ${className}`}>
      <Lock size={12} className="mt-0.5 shrink-0 text-slate-400" />
      <div className="min-w-0">
        <div className="text-slate-700">
          — Powered by <b>TBS</b> ·{" "}
          <a href={WHATSAPP_FOOTER_URL} target="_blank" rel="noopener noreferrer" className="font-medium text-indigo-600 hover:underline">
            www.blisssolution.in
          </a>
        </div>
        <div>Added automatically to the end of every WhatsApp message. It can&apos;t be edited or removed.</div>
      </div>
    </div>
  );
}
