import { forwardRef } from "react";
import { Textarea, TextareaProps } from "@chakra-ui/react";

/**
 * Chakra Textarea with the same dark styling as `Select` and `FormTextField`:
 * gray-200 text, gray border, darker gray on hover, purple on focus.
 * Any Chakra prop passed in overrides the defaults.
 */
export const TextArea = forwardRef<HTMLTextAreaElement, TextareaProps>((props, ref) => (
    <Textarea
        ref={ref}
        color="gray.200"
        _placeholder={{ color: "gray.500" }}
        borderColor="#4b5563"
        boxShadow="none"
        _hover={{ borderColor: "#374151", backgroundColor: "#374151" }}
        _focusVisible={{ borderColor: "#7429C6", boxShadow: "none", backgroundColor: "transparent" }}
        {...props}
    />
));
TextArea.displayName = "TextArea";

export default TextArea;
