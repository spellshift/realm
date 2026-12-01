import { Theme } from "react-select";

// Dark react-select theme matching the app's gray-900 surfaces. Pass as `theme={darkSelectTheme}`.
export const darkSelectTheme = (theme: Theme): Theme => ({
    ...theme,
    colors: {
        ...theme.colors,
        primary: "#7429C6",
        primary75: "#8a47d6",
        primary50: "#2b292d",
        primary25: "#232225",
        danger: "#f87171",
        dangerLight: "#7f1d1d",
        neutral0: "#1a191b",
        neutral5: "#121113",
        neutral10: "#232225",
        neutral20: "#2b292d",
        neutral30: "#625f69",
        neutral40: "#6f6d78",
        neutral50: "#6f6d78",
        neutral60: "#7c7a85",
        neutral70: "#b5b2bc",
        neutral80: "#eeeef0",
        neutral90: "#ffffff",
    },
});
