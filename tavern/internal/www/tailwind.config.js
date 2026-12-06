/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Radix `mauveDark` palette, inverted so the darkest Tailwind shade
        // maps to the darkest mauve shade (gray-900 -> mauve1, gray-800 -> mauve2, ...).
        // Keep src/theme.ts's gray palette in sync with this - it reads from
        // `tailwindcss/colors` directly and does not see this override.
        gray: {
          50: '#fcfcfc',
          100: '#eeeef0', // mauve12
          200: '#b5b2bc', // mauve11
          300: '#7c7a85', // mauve10
          400: '#6f6d78', // mauve9
          500: '#625f69', // mauve8
          600: '#2b292d', // mauve4
          700: '#232225', // mauve3
          800: '#1a191b', // mauve2
          900: '#121113', // mauve1
          950: '#030712',
        },
      },
      minWidth: {
        '128': '32rem',
      }
    },
  },
  plugins: [
  ],
}
