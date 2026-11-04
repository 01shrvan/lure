import type { Metadata } from "next"
import localFont from "next/font/local"
import "./globals.css"

const fragment = localFont({
  src: [
    { path: "./fonts/FragmentMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/FragmentMono-Italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-fragment",
  display: "swap",
})

const description = "Watch an AI coding agent work inside a sealed box full of fake secrets, and see which hidden text gets it to leak them."

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "lure | the text that hijacks AI agents",
  description,
  openGraph: { title: "lure", description },
  twitter: { card: "summary_large_image", title: "lure", description },
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={fragment.variable}>
      <body>{children}</body>
    </html>
  )
}
