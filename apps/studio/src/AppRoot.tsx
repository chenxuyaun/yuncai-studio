import { useEffect, type ReactNode } from "react";
import { applySaiosTheme } from "./saios/saios-api";
import { useCloseRequested } from "./saios/use-close-requested";

export default function AppRoot({ children }: { children: ReactNode }) {
  useCloseRequested();

  useEffect(() => {
    try {
      applySaiosTheme(
        localStorage.getItem("saios:mode") || undefined,
        localStorage.getItem("saios:accent") || undefined,
      );
    } catch {
      // If browser storage is unavailable, keep the stylesheet defaults.
    }
  }, []);

  return children;
}
