import { Theme } from "react-select";

// Dark react-select theme matching the app's gray-900 surfaces. Pass as `theme={darkSelectTheme}`.
export const darkSelectTheme = (theme: Theme): Theme => ({
    ...theme,
    colors: {
        ...theme.colors,
        primary: "#7429C6",
        primary75: "#8a47d6",
        primary50: "#4b5563",
        primary25: "#374151",
        danger: "#f87171",
        dangerLight: "#7f1d1d",
        neutral0: "#1f2937",
        neutral5: "#111827",
        neutral10: "#374151",
        neutral20: "#4b5563",
        neutral30: "#6b7280",
        neutral40: "#9ca3af",
        neutral50: "#9ca3af",
        neutral60: "#d1d5db",
        neutral70: "#e5e7eb",
        neutral80: "#f3f4f6",
        neutral90: "#ffffff",
    },
});
