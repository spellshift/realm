import { Tooltip as ChakraTooltip, TooltipProps as ChakraTooltipProps } from "@chakra-ui/react";

const Tooltip = ({ label, ...props }: ChakraTooltipProps) => {
    return <ChakraTooltip
        label={label}
        bg="gray.800"
        color="gray.100"
        borderWidth="1px"
        borderColor="gray.700"
        {...props}>
        {props.children}
    </ChakraTooltip>;
}
export default Tooltip;
