import { RadioGroup } from "@headlessui/react";

type Option<T extends string | number> = { label: string; value: T };

type Props<T extends string | number> = {
    label: string;
    options: Option<T>[];
    value: T;
    onChange: (value: T) => void;
};

export const SegmentedControl = <T extends string | number>({ label, options, value, onChange }: Props<T>) => (
    <RadioGroup
        value={value}
        onChange={onChange}
        aria-label={label}
        className="inline-flex w-fit max-w-full flex-wrap self-start rounded-lg bg-gray-700 p-1"
    >
        {options.map((option) => (
            <RadioGroup.Option
                key={option.value}
                value={option.value}
                className={({ checked }) =>
                    `cursor-pointer px-4 py-1.5 text-sm font-medium rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-600 ${
                        checked
                            ? "bg-gray-900 text-purple-600 semi-bold shadow-sm"
                            : "text-gray-400 hover:text-white hover:bg-gray-700"
                    }`
                }
            >
                {option.label}
            </RadioGroup.Option>
        ))}
    </RadioGroup>
);
