import { tv } from 'tailwind-variants';

export const baseButton = tv({
  base: 'text-center relative font-semibold whitespace-nowrap align-middle outline-none inline-flex items-center justify-center select-none rounded-md shadow-sm disabled:opacity-50 disabled:cursor-not-allowed',
  variants: {
    size: {
      xs: 'text-xs py-1 px-2',
      sm: 'text-sm py-1 px-2',
      md: 'text-sm py-2 px-4',
      lg: 'text-base py-3 px-6',
      xl: 'text-lg py-4 px-8',
      xxl: 'text-xl py-5 px-10',
      square_xs: 'text-xs h-4 w-4 p-1',
      square_sm: 'text-sm h-6 w-6 p-1',
      square_md: 'text-base h-8 w-8 p-1',
      square_lg: 'text-lg h-10 w-10 p-1',
      square_xl: 'text-xl h-12 w-12 p-1',
    },
    xPadding:{
      none: 'px-[0px]',
      xs: 'px-[4px]',
      sm: 'px-[8px]',
      md: 'px-[12px]',
      lg: 'px-[16px]',
    },
    vPadding: {
      none: 'py-[0px]',
      xs: 'py-[4px]',
      sm: 'py-[8px]',
      md: 'py-[12px]',
      lg: 'py-[16px]',
    },
    vSpace: {
      xs: 'my-1',
      sm: 'my-2',
      md: 'my-4',
      lg: 'my-6',
    },
    HSpace: {
      xs: 'mx-1',
      sm: 'mx-2',
      md: 'mx-4',
      lg: 'mx-6',
    },
    align: {
      center: 'mx-auto',
      right: 'ml-auto',
      left: 'mr-auto',
      top: 'mb-auto',
      bottom: 'mt-auto',
    },
    rounded: {
      none: 'rounded-none',
      xs: 'rounded-[2px]',
      sm: 'rounded-[4px]',
      normal: 'rounded-[8px]',
      lg: 'rounded-[12px]',
      full: 'rounded-full',
    },
    behavior: {
      block: 'w-full',
    },
  },
});

// create solid button styles
export const solidButton = tv({
  extend: baseButton,
  variants: {
    color: {
      purple:
        'btn-primary',
      gray: 'bg-gray-800 text-gray-100 hover:bg-gray-700',
      red: 'bg-red-700 text-white hover:bg-red-800',
      green: 'bg-green-800 text-white hover:bg-green-700'
    },
  },
});

//create outline button styles
export const outlineButton = tv({
  extend: baseButton,
  base: 'ring-1',
  variants: {
    color: {
      purple: 'text-purple-600 ring-purple-600 hover:bg-gray-700',
      gray: 'text-gray-100 ring-gray-300  hover:bg-gray-700',
      red: 'text-red-600 ring-red-600 hover:bg-gray-700',
      green: 'text-green-600 ring-green-600 hover:bg-gray-700'
    },
  },
});

//create ghost button styles
export const ghostButton = tv({
  extend: baseButton,
  variants: {
    color: {
      purple: 'text-purple-600 hover:bg-gray-700',
      gray: 'text-gray-100  hover:bg-gray-700',
      red: 'text-red-600 hover:bg-gray-700',
      green: 'text-green-600 hover:bg-gray-700'
    },
  },
});
