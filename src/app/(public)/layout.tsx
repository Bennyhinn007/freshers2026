import { Cinzel, Plus_Jakarta_Sans } from "next/font/google";
import { FortisFooter, FortisHeader } from "@/components/fortis/chrome";
import { FortisLoader } from "@/components/fortis/loader";
import "./fortis.css";

// Cinzel is used only for the FORTIS 2026 wordmark.
const cinzel = Cinzel({ subsets: ["latin"], weight: ["600"], variable: "--font-cinzel", display: "swap" });
const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], style: ["normal", "italic"], variable: "--font-jakarta", display: "swap" });

/** Public FORTIS 2026 shell (event, vote, success, results). The admin area keeps its own plain styling. */
export default function PublicLayout({ children }: LayoutProps<"/">) {
  return (
    <div className={`fortis ${cinzel.variable} ${jakarta.variable} flex min-h-dvh flex-col`}>
      <FortisLoader />
      <FortisHeader />
      <div className="flex flex-1 flex-col">{children}</div>
      <FortisFooter />
    </div>
  );
}
