"use client";

import { useEffect } from "react";

/**
 * Makes casual inspection of the portal harder in production builds:
 * blocks the right-click menu, the DevTools / view-source / save shortcuts,
 * text dragging of images, and pauses the page while DevTools is docked open.
 *
 * This is a deterrent, not security: anything sent to a browser can still be
 * read by a determined user. Real protection is the API's auth + role checks.
 */
export default function InspectGuard() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;

    const blockMenu = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      // Keep the normal menu inside text fields (paste, spell-check).
      if (el?.closest("input, textarea, [contenteditable='true']")) return;
      e.preventDefault();
    };

    const blockKeys = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const blocked =
        key === "f12" ||
        (ctrl && e.shiftKey && ["i", "j", "c", "k", "e", "m"].includes(key)) || // DevTools panels
        (e.metaKey && e.altKey && ["i", "j", "c", "u"].includes(key)) || // macOS DevTools / source
        (ctrl && ["u", "s"].includes(key)); // view source, save page
      if (blocked) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const blockDrag = (e: DragEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === "IMG") e.preventDefault();
    };

    window.addEventListener("contextmenu", blockMenu);
    window.addEventListener("keydown", blockKeys, true);
    window.addEventListener("dragstart", blockDrag);

    // Docked DevTools shrink the viewport a lot; cover the app while it's open.
    const overlay = document.createElement("div");
    overlay.setAttribute(
      "style",
      "position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;background:#0f172a;color:#fff;font:600 15px system-ui,sans-serif;text-align:center;padding:24px",
    );
    overlay.textContent = "Developer tools are not allowed on this portal. Close them to continue.";
    document.body.appendChild(overlay);
    const check = () => {
      const open = window.outerWidth - window.innerWidth > 200 || window.outerHeight - window.innerHeight > 260;
      overlay.style.display = open ? "flex" : "none";
    };
    const timer = window.setInterval(check, 1000);
    window.addEventListener("resize", check);

    return () => {
      window.removeEventListener("contextmenu", blockMenu);
      window.removeEventListener("keydown", blockKeys, true);
      window.removeEventListener("dragstart", blockDrag);
      window.removeEventListener("resize", check);
      window.clearInterval(timer);
      overlay.remove();
    };
  }, []);

  return null;
}
