import { useCallback, useMemo } from "react";
import Select, { createFilter, MultiValue, ThemeConfig } from "react-select";
import { FilterBarOption } from "../../utils/interfacesUI";
import { useBeaconFilterBar } from "./useBeaconFilterBar";
import { BeaconFilterBarProps } from "./types";

const darkSelectTheme: ThemeConfig = (selectTheme) => ({
    ...selectTheme,
    colors: {
        ...selectTheme.colors,
        primary: "#a855f7",
        primary75: "#9333ea",
        primary50: "#4c1d95",
        primary25: "#252c3d",
        neutral0: "#181b24",
        neutral5: "#1f2430",
        neutral10: "#2d3548",
        neutral20: "#374151",
        neutral30: "#4b5563",
        neutral40: "#9ca3af",
        neutral50: "#9ca3af",
        neutral60: "#d1d5db",
        neutral70: "#e5e7eb",
        neutral80: "#f3f4f6",
        neutral90: "#ffffff",
    },
});

export function BeaconFilterBar({
    value,
    defaultValue,
    onChange,
    isDisabled,
    hideStatusFilter,
    theme = "light",
}: BeaconFilterBarProps) {
    const { options, isLoading } = useBeaconFilterBar({ hideStatusFilter });
    const isDark = theme === "dark";
    const selectTheme = useMemo(() => (isDark ? darkSelectTheme : undefined), [isDark]);

    const handleChange = useCallback(
        (selected: MultiValue<FilterBarOption>) => {
            onChange([...selected]);
        },
        [onChange]
    );

    return (
        <div className="flex flex-col gap-1">
            <label className={`font-medium ${isDark ? "text-gray-200" : "text-gray-700"}`}>Beacon fields</label>
            <Select
                isDisabled={isDisabled}
                isLoading={isLoading}
                isSearchable
                isMulti
                theme={selectTheme}
                options={options}
                onChange={handleChange}
                filterOption={createFilter({
                    matchFrom: "any",
                    stringify: (option) => `${option.label}`,
                })}
                value={value}
                defaultValue={defaultValue}
            />
        </div>
    );
}
