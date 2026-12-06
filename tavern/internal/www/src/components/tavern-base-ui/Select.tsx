import ReactSelect, { GroupBase, Props, StylesConfig } from "react-select";
import ReactCreatableSelect from "react-select/creatable";
import { darkSelectTheme } from "../../utils/selectTheme";

/**
 * Shared react-select styling (hover, focus, selected-option accent) used by every
 * select field in the app. Use `Select` / `CreatableSelect` below rather than
 * importing react-select directly so all selects stay visually consistent.
 */
export function getSelectStyles<
    Option = unknown,
    IsMulti extends boolean = boolean,
    Group extends GroupBase<Option> = GroupBase<Option>,
>(): StylesConfig<Option, IsMulti, Group> {
    return {
        // Default text color (mauve gray.200) for the dark background; children inherit it.
        // Callers can override via `styles.container`.
        container: (base: any) => ({ ...base, color: "#b5b2bc" }),
        input: (base: any) => ({ ...base, color: "inherit" }),
        control: (base: any, state: any) => ({
            ...base,
            border: "1px solid #2b292d",
            boxShadow: "none",
            "&:hover": {
                cursor: "pointer",
                ...(state.menuIsOpen
                    ? { borderColor: "#7429C6" }
                    : { backgroundColor: "#232225", borderColor: "#232225", color: "#eeeef0" }),
            },
        }),
        dropdownIndicator: (base: any) => ({ ...base, color: "inherit" }),
        singleValue: (base: any) => ({ ...base, color: "inherit" }),
        option: (base: any, state: any) => ({
            ...base,
            backgroundColor: "inherit",
            color: "inherit",
            borderRadius: "0.375rem",
            borderLeft: state.isSelected ? "3px solid #7429C6" : "3px solid transparent",
            "&:hover": {
                backgroundColor: "#232225",
                borderColor: "#232225",
                color: "#eeeef0",
                cursor: "pointer",
            },
            "&:active": {
                backgroundColor: "#7429C6",
                borderColor: "#7429C6",
                color: "#eeeef0",
            },
        }),
    };
}

/** Layers caller-provided style overrides on top of the shared styles, key by key. */
function mergeStyles<Option, IsMulti extends boolean, Group extends GroupBase<Option>>(
    overrides?: StylesConfig<Option, IsMulti, Group>
): StylesConfig<Option, IsMulti, Group> {
    const base = getSelectStyles<Option, IsMulti, Group>() as Record<string, any>;
    if (!overrides) return base as StylesConfig<Option, IsMulti, Group>;
    const merged: Record<string, any> = { ...base };
    for (const [key, override] of Object.entries(overrides)) {
        const baseFn = base[key];
        merged[key] = baseFn
            ? (provided: any, state: any) => (override as any)(baseFn(provided, state), state)
            : override;
    }
    return merged as StylesConfig<Option, IsMulti, Group>;
}

export function Select<
    Option = unknown,
    IsMulti extends boolean = false,
    Group extends GroupBase<Option> = GroupBase<Option>,
>({ styles, theme, ...props }: Props<Option, IsMulti, Group>) {
    return (
        <ReactSelect<Option, IsMulti, Group>
            theme={theme ?? darkSelectTheme}
            styles={mergeStyles<Option, IsMulti, Group>(styles)}
            {...props}
        />
    );
}

export function CreatableSelect<
    Option = unknown,
    IsMulti extends boolean = false,
    Group extends GroupBase<Option> = GroupBase<Option>,
>({ styles, theme, ...props }: Props<Option, IsMulti, Group> & {
    onCreateOption?: (inputValue: string) => void;
}) {
    return (
        <ReactCreatableSelect<Option, IsMulti, Group>
            theme={theme ?? darkSelectTheme}
            styles={mergeStyles<Option, IsMulti, Group>(styles)}
            {...props}
        />
    );
}

export default Select;
