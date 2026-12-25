import type { Metadata } from "next";
import type { ReactNode } from "react";
import "brookmd/styles.css";
import "./globals.css";

export const metadata: Metadata = { title: "brookmd with the Next.js App Router" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
