import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Solana Payments Starter (devnet)",
  description: "Invoices with Solana Pay, SDP payouts and x402 agent payments on Solana devnet.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="inner">
            <span className="brand">Solana Payments Starter</span>
            <span className="badge devnet" title="Everything in this app uses Solana devnet. Devnet tokens have no value.">
              DEVNET ONLY
            </span>
            <nav>
              <Link href="/">Invoices</Link>
              <Link href="/payouts">SDP payouts</Link>
              <Link href="/agent">x402 agent</Link>
            </nav>
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
