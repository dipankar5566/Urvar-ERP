import type { Metadata, Viewport } from "next";
import { DM_Sans, Fira_Code, Plus_Jakarta_Sans } from "next/font/google";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

// Verdana Health type system: Plus Jakarta Sans for headings, DM Sans for
// body/UI, Fira Code for quantities, codes and other tabular numerals.
const dmSans = DM_Sans({ variable: "--font-dm-sans", subsets: ["latin"] });
const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
});
const firaCode = Fira_Code({ variable: "--font-fira-code", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Urvar ERP",
  description: "Manufacturing ERP for Urvar Natural Pvt. Ltd.",
};

// viewport-fit=cover lets env(safe-area-inset-*) report real values on notched
// phones, which the sticky mobile header and the drawer footer pad themselves with.
export const viewport: Viewport = { viewportFit: "cover" };

// Runs synchronously from the server-rendered HTML, before hydration, to
// apply the stored/system theme class before first paint — replaces
// next-themes' own internal script-injection component, which triggers a
// React 19 "Encountered a script tag while rendering React component"
// console warning whenever its subtree remounts client-side (confirmed
// unresolved upstream: pacocoursey/next-themes#397). A literal <script>
// authored directly in this Server Component's stable JSX is never
// recreated by React on the client, so it never hits that warning path.
const THEME_INIT_SCRIPT = `
(function () {
  try {
    var stored = localStorage.getItem("theme");
    var theme = stored === "light" || stored === "dark" ? stored : "system";
    var resolved = theme === "system"
      ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
      : theme;
    if (resolved === "dark") document.documentElement.classList.add("dark");
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${dmSans.variable} ${jakarta.variable} ${firaCode.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <ThemeProvider>
          {children}
          <Toaster richColors position="top-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
