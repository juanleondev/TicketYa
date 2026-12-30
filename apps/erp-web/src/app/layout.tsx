import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "@/components/providers";
import { cn } from "@/lib/utils";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "TicketYa ERP", template: "%s · TicketYa ERP" },
  description: "Ventas, compras, inventario y comprobantes",
  icons: "/icon.svg",
};

export const viewport: Viewport = { themeColor: "#4338ca" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es-PE" className={cn("font-sans", geist.variable)}>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
