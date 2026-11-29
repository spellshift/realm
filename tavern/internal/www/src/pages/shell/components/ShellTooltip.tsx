import React from "react";
import { Tooltip, TooltipProps } from "@chakra-ui/react";

export interface ShellTooltipProps extends Omit<TooltipProps, "children"> {
  children: React.ReactElement;
}

export const ShellTooltip: React.FC<ShellTooltipProps> = ({
  children,
  label,
  placement = "top",
  isDisabled,
  bg = "#111827",
  color = "white",
  borderRadius = "md",
  border = "1px solid #374151",
  fontSize = "xs",
  px = 2,
  py = 1,
  openDelay = 250,
  hasArrow = true,
  ...rest
}) => {
  if (!label || isDisabled) {
    return children;
  }

  return (
    <Tooltip
      label={label}
      placement={placement}
      bg={bg}
      color={color}
      borderRadius={borderRadius}
      border={border}
      fontSize={fontSize}
      px={px}
      py={py}
      openDelay={openDelay}
      hasArrow={hasArrow}
      zIndex={60}
      {...rest}
    >
      {children}
    </Tooltip>
  );
};

export default ShellTooltip;
