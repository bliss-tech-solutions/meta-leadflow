import { Fragment } from "react";

/**
 * Renders text the way WhatsApp shows it: *bold*, _italic_, ~strikethrough~ and
 * tappable links, instead of showing the raw formatting marks.
 */
export default function WhatsAppText({ text }: { text: string }) {
  const parts = String(text || "").split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|https?:\/\/[^\s]+)/g);
  return (
    <>
      {parts.map((p, i) => {
        if (p.length > 2 && p.startsWith("*") && p.endsWith("*")) return <b key={i}>{p.slice(1, -1)}</b>;
        if (p.length > 2 && p.startsWith("_") && p.endsWith("_")) return <i key={i}>{p.slice(1, -1)}</i>;
        if (p.length > 2 && p.startsWith("~") && p.endsWith("~")) return <s key={i}>{p.slice(1, -1)}</s>;
        if (/^https?:\/\//.test(p))
          return (
            <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="text-sky-700 underline-offset-2 hover:underline">
              {p}
            </a>
          );
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </>
  );
}
