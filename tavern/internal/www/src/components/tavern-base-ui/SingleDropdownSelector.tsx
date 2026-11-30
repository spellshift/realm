import { FC } from "react";
import Select from "react-select"
import { darkSelectTheme } from "../../utils/selectTheme";

export type Option = {
    label: string;
    value: string;
}
type SingleDropdownSelectorProps = {
    label: string;
    options: Array<Option>;
    setSelectedOption: any;
    isSearchable?: boolean;
    defaultValue?: Option;
    /** "sm" matches Chakra's `<Input size="sm" />` (32px tall, 14px text) for use beside text inputs. */
    size?: "sm" | "md";
}
const SingleDropdownSelector: FC<SingleDropdownSelectorProps> = ({
    label,
    options,
    setSelectedOption,
    isSearchable = true,
    defaultValue,
    size = "md",
}) => {
    const compact = size === "sm";

    const styles = {
        container: (base: any) => ({
            ...base,
            ...(compact && { fontSize: "14px" }),
        }),
        valueContainer: (base: any) => ({
            ...base,
            // 10px + the 2px singleValue margin lines the text up with a 12px-padded Input.
            ...(compact && { padding: "0 10px" }),
        }),
        control: (base: any, state: any) => ({
            ...base,
            ...(compact && { minHeight: "32px" }),
            border: "1px solid #4b5563",
            boxShadow: "none",
            "&:active": {
                borderColor: '#7429C6'
            },
            "&:select": {
                borderColor: '#7429C6'
            },
            "&:focus": {
                borderColor: '#7429C6'
            },
            "&:hover": {
                cursor: "pointer",
                // Mirror the option hover style while the menu is closed.
                ...(state.menuIsOpen
                    ? { borderColor: '#7429C6' }
                    : { backgroundColor: "#374151", borderColor: "#374151", color: "white" }),
            }
        }),
        dropdownIndicator: (base: any) => ({
            ...base,
            color: "inherit",
            ...(compact && { padding: "5px" }),
        }),
        singleValue: (base: any) => ({
            ...base,
            color: "inherit"
        }),
        option: (base: any, state: any) => ({
            ...base,
            backgroundColor: 'inherit',
            color: 'inherit',
            borderRadius: '0.375rem',
            borderLeft: state.isSelected ? '3px solid #7429C6' : '3px solid transparent',
            "&:hover": {
                backgroundColor: "#374151",
                borderColor: "#374151",
                color: "white",
                cursor: "pointer"
            },
            "&:active": {
                backgroundColor: "#7429C6",
                borderColor: "#7429C6",
                color: "white"
            }
        })
    };

    return (
        <div className="min-w-[140px]">
            <Select
                isSearchable={isSearchable}
                styles={styles}
                theme={darkSelectTheme}
                defaultValue={defaultValue || options[0]}
                onChange={setSelectedOption}
                name={label}
                options={options}
            />
        </div>
    );
}
export default SingleDropdownSelector;
