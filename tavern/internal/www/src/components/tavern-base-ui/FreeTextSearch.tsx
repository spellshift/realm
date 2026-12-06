import { SearchIcon } from "@chakra-ui/icons";
import { Input, InputGroup, InputLeftElement } from "@chakra-ui/react";
import React, { useEffect, useRef, useState } from "react";
import { debounce } from "lodash"

type Props = {
    placeholder: string;
    defaultValue?: string;
    setSearch: (args: string) => void;
    isDisabled?: boolean;
    labelVisible?: boolean;
}
const FreeTextSearch = (props: Props) => {
    const { placeholder, defaultValue, setSearch, isDisabled, labelVisible= true } = props;
    const [inputValue, setInputValue] = useState(defaultValue || "");

    const debouncedSearch = useRef(
        debounce(async (criteria) => {
            setSearch(criteria);
        }, 400)
    ).current;

    async function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
        setInputValue(e.target.value);
        debouncedSearch(e.target.value);
    }

    useEffect(() => {
        return () => {
            debouncedSearch.cancel();
        };
    }, [debouncedSearch]);

    // Sync input value when defaultValue changes externally (e.g., clear filters)
    useEffect(() => {
        setInputValue(defaultValue || "");
    }, [defaultValue]);

    return (
        <div className="flex flex-col gap-1 text-gray-200">
            {labelVisible && <label className="text-gray-300 font-medium"> {placeholder}</label>}
            <InputGroup className=" border-gray-600">
                <InputLeftElement pointerEvents='none'>
                    <SearchIcon color='gray.300' />
                </InputLeftElement>
                <Input
                    aria-label={placeholder}
                    type='text'
                    value={inputValue}
                    placeholder={placeholder}
                    onChange={handleChange}
                    disabled={isDisabled}
                    // Match SingleDropdownSelector: gray border, purple on focus, gray-700 on hover.
                    borderColor="gray.600"
                    boxShadow="none"
                    _hover={{ borderColor: "gray.700"}}
                    _focusVisible={{ borderColor: "#7429C6", boxShadow: "none" }}
                />
            </InputGroup>
        </div>
    );
}
export default FreeTextSearch;
