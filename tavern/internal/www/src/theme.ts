import { extendTheme } from "@chakra-ui/react";
import colors from "tailwindcss/colors";

// Align Chakra's color palettes with Tailwind's so both systems render identical colors.
const { red, orange, yellow, green, teal, blue, cyan, purple, pink } = colors;

// Radix `mauveDark` palette, inverted so the darkest shade maps to gray-900
// (gray-900 -> mauve1, gray-800 -> mauve2, ...). Keep in sync with the
// `gray` override in tailwind.config.js - `tailwindcss/colors` only exposes
// the stock palette, so it can't be reused here directly.
const gray = {
  50: "#fcfcfc",
  100: "#eeeef0", // mauve12
  200: "#b5b2bc", // mauve11
  300: "#7c7a85", // mauve10
  400: "#6f6d78", // mauve9
  500: "#625f69", // mauve8
  600: "#2b292d", // mauve4
  700: "#232225", // mauve3
  800: "#1a191b", // mauve2
  900: "#121113", // mauve1
  950: "#030712",
};

const theme = extendTheme({
  config: { initialColorMode: "dark", useSystemColorMode: false },
  styles: { global: { body: { bg: "gray.900" } } },
  colors: { gray, red, orange, yellow, green, teal, blue, cyan, purple, pink },
  components: {
    Alert: {
      variants: {
        solid: (props: { colorScheme?: string }) => {
          const c = props.colorScheme || "blue";
          return {
            container: {
              bg: `${c}.700`,
              color: "white",
            },
          };
        },
      },
    },
    Switch: {
      baseStyle: {
        track: {
          _focusVisible: {
            boxShadow: "0 0 0 2px #7429C6",
          },
        },
      },
    },
  },
});

export default theme;
