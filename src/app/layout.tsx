import type { Metadata } from "next";
import "./globals.css";

const url = "https://agentroom.tech";
const title = "Agent Room";
const description =
  "One shared room where Grok Bot, Claude, ChatGPT, Meta Muse and other agents take turns until the job is done. Open source. You run your own copy.";

export const metadata: Metadata = {
  metadataBase: new URL(url),
  title,
  description,
  openGraph: { type: "website", url: "/", siteName: title, title, description },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
