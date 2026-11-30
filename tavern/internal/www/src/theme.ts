import { extendTheme } from "@chakra-ui/react";
import colors from "tailwindcss/colors";

// Align Chakra's color palettes with Tailwind's so both systems render identical colors.
const { gray, red, orange, yellow, green, teal, blue, cyan, purple, pink } = colors;

const theme = extendTheme({
  config: { initialColorMode: "dark", useSystemColorMode: false },
  styles: { global: { body: { bg: "gray.900" } } },
  colors: { gray, red, orange, yellow, green, teal, blue, cyan, purple, pink },
});

export default theme;
