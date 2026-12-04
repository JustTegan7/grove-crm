import {
  createTheme,
  defaultVariantColorsResolver,
  type CSSVariablesResolver,
  type MantineColorsTuple,
  type VariantColorsResolver,
} from "@mantine/core";

/**
 * Mantine theme built from the Grove tokens in app/globals.css.
 *
 * The "grove" palette runs from lime to deep teal so the primary shade can be teal (#0F3D3A)
 * in light mode and lime (#B8E066) in dark mode, matching --primary in each theme.
 * The "dark" palette is the Grove dark surface scale, so Mantine's dark mode uses Grove colors.
 */
const grove: MantineColorsTuple = [
  "#f4fae6",
  "#e6f4c6",
  "#cfe99a",
  "#B8E066", // dark mode primary (--primary in dark)
  "#8fc25a",
  "#5a9a5e",
  "#2f735c",
  "#1a5a50",
  "#0F3D3A", // light mode primary (--primary in light)
  "#0a2b29",
];

const dark: MantineColorsTuple = [
  "#E8EFE6", // text
  "#C5D3CE",
  "#9AB0A8", // dimmed
  "#6F8A82",
  "#24403A", // borders
  "#18302A", // hover
  "#12241F", // inputs
  "#0B1A18", // body
  "#081412",
  "#050d0c",
];

// Filled primary buttons use --primary-fg as text, like .btn-primary does.
const variantColorResolver: VariantColorsResolver = (input) => {
  const base = defaultVariantColorsResolver(input);
  const isPrimary = !input.color || input.color === "grove";
  if (isPrimary && input.variant === "filled") return { ...base, color: "var(--primary-fg)" };
  return base;
};

export const groveTheme = createTheme({
  primaryColor: "grove",
  primaryShade: { light: 8, dark: 3 },
  colors: { grove, dark },
  white: "#FFFFFF",
  black: "#0B1A18",
  fontFamily: "var(--font-figtree), system-ui, sans-serif",
  headings: { fontFamily: "var(--font-bricolage), system-ui, sans-serif", fontWeight: "700" },
  lineHeights: { md: "1.5" },
  radius: { xs: "6px", sm: "8px", md: "12px", lg: "18px", xl: "24px" },
  defaultRadius: "sm",
  cursorType: "pointer",
  focusRing: "auto",
  variantColorResolver,
  components: {
    Card: { defaultProps: { withBorder: true, radius: "md" } },
    Paper: { defaultProps: { radius: "md" } },
    Menu: { defaultProps: { shadow: "md", radius: "md" } },
    Select: { defaultProps: { checkIconPosition: "right", allowDeselect: false } },
  },
});

/** Points Mantine's surface and text variables at the Grove tokens so both systems always match. */
const shared = {
  "--mantine-color-body": "var(--surface)",
  "--mantine-color-text": "var(--fg)",
  "--mantine-color-dimmed": "var(--muted)",
  "--mantine-color-placeholder": "var(--muted)",
  "--mantine-color-default": "var(--surface)",
  "--mantine-color-default-hover": "var(--surface-2)",
  "--mantine-color-default-color": "var(--fg)",
  "--mantine-color-default-border": "var(--border)",
  "--mantine-color-anchor": "var(--primary)",
};

export const groveCssVariables: CSSVariablesResolver = () => ({
  variables: {},
  light: shared,
  dark: shared,
});
