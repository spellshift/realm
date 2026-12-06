import { Input, InputProps } from "@chakra-ui/react";

type Props = {
    htmlFor: string;
    label: string;
    required?: boolean;
} & InputProps;
const FormTextField = (props: Props) => {
    const {htmlFor, label, required = false, ...rest} = props;
    return (
        <div className="flex flex-col gap-1">
            <label htmlFor={htmlFor} className="text-gray-300 font-medium">
                {label}{required && <span className="text-red-500 ml-1" aria-hidden="true">*</span>}
            </label>
            <Input
                id={htmlFor}
                colorScheme="purple"
                name={htmlFor}
                required={required}
                // Match FreeTextSearch: gray border, purple on focus, darker gray on hover.
                color="gray.100"
                _placeholder={{ color: "gray.500" }}
                borderColor="gray.600"
                boxShadow="none"
                _hover={{ borderColor: "gray.700" }}
                _focusVisible={{ borderColor: "#7429C6", boxShadow: "none" }}
                {...rest}
            />
        </div>
    )
}
export default FormTextField;
