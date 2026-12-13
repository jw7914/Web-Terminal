/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        do: {
          navy: '#031b4e',
          'navy-light': '#0a255e',
          'navy-hover': '#0f2f70',
          blue: '#0069ff',
          'blue-bright': '#0080ff',
          'blue-hover': '#0059d6',
          green: '#15cd72',
          surface: '#f5f7fb',
          border: '#e5e8ed',
          muted: '#5b6987',
        },
      },
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'sans-serif',
        ],
        mono: [
          '"JetBrains Mono"',
          '"Fira Code"',
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};
