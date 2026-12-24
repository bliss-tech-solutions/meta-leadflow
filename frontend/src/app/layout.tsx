import "./globals.css";
import InspectGuard from "../components/InspectGuard";

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <InspectGuard />
        {children}
      </body>
    </html>
  );
}
