import { FC } from "react";
import { Select } from "./Select";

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
        }),
        dropdownIndicator: (base: any) => ({
            ...base,
            ...(compact && { padding: "5px" }),
        }),
    };

    return (
        <div className="min-w-[140px] text-gray-200">
            <Select
                isSearchable={isSearchable}
                styles={styles}
                defaultValue={defaultValue || options[0]}
                onChange={setSelectedOption}
                name={label}
                options={options}
            />
        </div>
    );
}
export default SingleDropdownSelector;
