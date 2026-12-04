"use client";

import { useCallback } from "react";
import { MantineProvider, localStorageColorSchemeManager, useMantineColorScheme } from "@mantine/core";
import { groveCssVariables, groveTheme } from "../lib/mantine-theme";
import { THEME_KEY } from "../lib/theme-key";

// Same storage key Grove already uses, so a saved light or dark choice carries over.
const colorSchemeManager = localStorageColorSchemeManager({ key: THEME_KEY });

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <MantineProvider
      theme={groveTheme}
      cssVariablesResolver={groveCssVariables}
      colorSchemeManager={colorSchemeManager}
      defaultColorScheme="auto"
    >
      {children}
    </MantineProvider>
  );
}

/** Switches light or dark for both the Grove tokens (data-theme) and Mantine. */
export function useToggleTheme() {
  const { setColorScheme } = useMantineColorScheme();
  return useCallback(() => {
    const root = document.documentElement;
    const isDark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    const next = isDark ? "light" : "dark";
    root.dataset.theme = next;
    setColorScheme(next); // also saves it under THEME_KEY
  }, [setColorScheme]);
}
