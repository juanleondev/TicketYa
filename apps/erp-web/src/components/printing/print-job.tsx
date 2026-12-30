"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type Paper = "a4" | "80mm";

/** Loose sheets say which document they belong to. */
const a4 = (number: string) =>
  `@page { size: A4; margin: 12mm; @bottom-right { content: "${number} · Página " counter(page) " de " counter(pages); font: 8pt sans-serif } }`;
const PX_PER_MM = 96 / 25.4;

/**
 * Puts it alone on the paper (`.print-job` in globals.css) and opens the dialog. It goes away when they touch the page
 * again, not on `afterprint`: iPads fire that with the dialog still open, and draw the page again for the paper. Some
 * browsers never fire it.
 */
export function PrintJob({
  name,
  number,
  paper,
  onDone,
  children,
}: {
  /** Of the PDF. */
  name: string;
  number: string;
  paper: Paper;
  onDone: () => void;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    let title: string | null = null;
    let cancelled = false;
    const page = window.document.createElement("style");
    const finish = () => done.current();
    const print = async () => {
      const element = area.current;
      if (!element) return;
      const images = [...element.querySelectorAll("img")].map((image) => image.decode().catch(() => undefined));
      await Promise.all([...images, window.document.fonts.ready]);
      if (cancelled) return;
      // A roll has no length of its own: one page as long as the ticket, or it is cut in several.
      const length = Math.ceil(element.getBoundingClientRect().height / PX_PER_MM) + 4;
      page.textContent = paper === "a4" ? a4(number) : `@page { size: 80mm ${length}mm; margin: 0 }`;
      window.document.head.appendChild(page);
      title = window.document.title;
      window.document.title = name;
      try {
        window.print();
      } finally {
        window.addEventListener("pointerdown", finish, true);
        window.addEventListener("keydown", finish, true);
      }
    };
    print();
    return () => {
      cancelled = true;
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", finish, true);
      page.remove();
      if (title !== null) window.document.title = title;
    };
  }, [name, number, paper]);
  return createPortal(
    <div ref={area} aria-hidden className="print-job">
      {children}
    </div>,
    window.document.body,
  );
}
